import type { Address, Hex } from "viem";
import { action, campaignActions, orderActions } from "../checkout/orders.ts";
import { CheckoutError } from "../checkout/store.ts";
import type { Snapshot } from "./sync.ts";

type Activity = (
  campaign: Hex,
  height: bigint,
) => { optInOpens: number; optInStarts: number } | null;

export function merchantMetrics(sales: Snapshot["receipts"]) {
  const kept = sales.filter((o) => o.status === "finalized");
  const retained = kept.reduce((n, o) => n + BigInt(o.price), 0n);
  const cost = kept.reduce((n, o) => n + BigInt(o.reward), 0n);
  const ratio = (n: bigint, d: bigint) =>
    d === 0n ? null : { numerator: String(n), denominator: String(d) };
  const withdrawals = sales.flatMap((order) => order.credits.filter((credit) => credit.withdrawn));
  return {
    buyerWithdrawals: withdrawals.filter((c) => c.kind === "buyerRefund").length,
    sellerWithdrawals: withdrawals.filter((c) => c.kind === "saleProceeds").length,
    rewardWithdrawals: withdrawals.filter((c) => c.kind === "referralReward").length,
    paid: sales.length,
    pickedUp: sales.filter((r) => r.pickup).length,
    refunded: sales.filter((r) => r.status === "refunded").length,
    cancelled: sales.filter((r) => r.status === "cancelled").length,
    expired: sales.filter((r) => r.status === "expired").length,
    finalized: kept.length,
    retainedSales: String(retained),
    rewardSpend: String(cost),
    rewardCostPerKeptOrder: ratio(cost, BigInt(kept.length)),
    retainedSalesPerRewardUnit: ratio(retained, cost),
  };
}

// Only report confirmed orders and payouts for the current wallet. The price
// and referral budget use distinct ledgers even when both have been withdrawn.
export function accountStatement(snapshot: Snapshot, wallet: Address, activity?: Activity) {
  const { chainId, contract, height, hash, timestamp, confirmations, receipts } = snapshot;
  const sales = receipts.filter((o) => o.seller === wallet);
  const metrics = merchantMetrics(sales);
  const byCampaign = new Map<Hex, Snapshot["receipts"]>();
  for (const sale of sales) {
    const group = byCampaign.get(sale.campaignId) ?? [];
    group.push(sale);
    byCampaign.set(sale.campaignId, group);
  }
  const campaigns = snapshot.campaigns
    .filter((c) => c.owner === wallet)
    .map((c) => ({
      campaignId: c.campaignId,
      fundedAtBlock: String(c.fundedAtBlock),
      funding: c.funding,
      actions: campaignActions(wallet, contract, c.campaignId, c.closed, c.available),
      activity: activity?.(c.campaignId, height) ?? null,
      metrics: merchantMetrics(byCampaign.get(c.campaignId) ?? []),
      closed: c.closed,
      deposit: String(c.deposit),
      available: String(c.available),
      reserved: String(c.reserved),
      earned: String(c.finalized),
      reclaimed: String(c.reclaimed),
    }));
  const orders = receipts.flatMap((r) => {
    const role =
      wallet === r.seller
        ? "seller"
        : wallet === r.buyer
          ? "buyer"
          : wallet === r.referrer
            ? "referrer"
            : null;
    if (!role) return [];
    const reward = r.credits.find((c) => c.kind === "referralReward");
    const rewardStatus = reward
      ? reward.withdrawn
        ? "withdrawn"
        : "claimable"
      : r.resolution
        ? "released"
        : "pending";
    return [
      {
        role,
        orderId: r.orderId,
        campaignId: r.campaignId,
        price: r.price,
        reward: r.reward,
        status: r.status,
        pickupBy: r.payment.pickupBy,
        unlockAt: r.pickup?.unlockAt ?? null,
        rewardStatus,
        payment: r.payment,
        pickup: r.pickup,
        resolution: r.resolution
          ? {
              block: r.resolution.block,
              logIndex: r.resolution.logIndex,
              transaction: r.resolution.transaction,
            }
          : null,
        actions: orderActions(wallet, contract, r, timestamp),
      },
    ];
  });
  const credits = snapshot.credits
    .filter((c) => c.payee === wallet)
    .map((c) => ({
      sourceId: c.sourceId,
      allocationId: c.allocationId,
      issued: c.issued,
      withdrawal: c.withdrawal,
      kind: ["buyerRefund", "saleProceeds", "referralReward", "budgetReclaim"][c.kind],
      amount: String(c.amount),
      withdrawn: c.withdrawn,
      withdraw: c.withdrawn ? null : action(wallet, contract, "withdraw", c.allocationId),
    }));
  return {
    chainId,
    mode: snapshot.policy === 1 ? "meId" : "wallet",
    contract,
    block: String(height),
    hash,
    timestamp: String(timestamp),
    confirmations: String(confirmations),
    campaigns,
    orders,
    credits,
    metrics,
  };
}

export function statementReader(
  read: () => Promise<Snapshot>,
  contract: Address,
  activity?: Activity,
) {
  let inflight: Promise<Snapshot> | undefined;
  let last: Snapshot | undefined;
  let checkedAt = 0;
  return async (wallet: Address) => {
    if (!last || Date.now() - checkedAt > 10_000) {
      inflight ??= read().finally(() => {
        inflight = undefined;
      });
      last = await inflight;
      checkedAt = Date.now();
    }
    if (last.contract !== contract || last.timestamp < BigInt(Math.floor(Date.now() / 1000)) - 150n)
      throw new CheckoutError(503, "CHAIN_UNAVAILABLE");
    return accountStatement(last, wallet, activity);
  };
}
