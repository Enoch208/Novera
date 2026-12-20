import {
  checkoutAbi,
  evmUnitsPerUmec as unit,
  walletBuyerTag,
  walletMerchantScope,
} from "@novera/protocol";
import { publicLedger, publicHistory } from "./public-ledger.ts";
import { check, connect, hubTransport, safeError } from "./network.ts";

try {
  const transport = hubTransport(),
    client = connect(transport);
  const ledger = await publicLedger(transport);
  const entries = new Map(publicHistory.transactions.map((t) => [t.method, t]));
  check(entries.size === 4 && publicHistory.transactions.length === 4, "INCOMPLETE_HISTORY");
  const matches = (method: string, ref?: { block: string; transaction: string } | null) => {
    const expected = entries.get(method);
    return !!ref && expected?.hash === ref.transaction && expected.block === ref.block;
  };
  const campaign = ledger.campaigns.find((c) => matches("createCampaign", c.funding));
  const order = ledger.receipts.find((o) => matches("pay", o.payment));
  check(
    campaign &&
      order &&
      campaign.deposit === 2n * unit &&
      order.campaignId === campaign.campaignId &&
      order.price === String(20n * unit) &&
      order.reward === String(unit) &&
      order.status === "cancelled" &&
      order.resolution &&
      matches("cancel", order.resolution),
    "CHECKOUT_MISMATCH",
  );
  check(
    ledger.credits.some(
      (c) =>
        c.sourceId === order.orderId &&
        c.kind === 0 &&
        c.payee === order.buyer &&
        c.amount === 20n * unit &&
        matches("withdraw", c.withdrawal),
    ),
    "MISSING_REFUND",
  );
  const scope = walletMerchantScope(order.seller);
  const states = await Promise.all(
    [order.payment.block, order.resolution.block].map((block) =>
      client.readContract({
        address: ledger.contract,
        abi: checkoutAbi,
        functionName: "rewardStatus",
        args: [scope, walletBuyerTag(scope, order.buyer)],
        blockNumber: BigInt(block),
      }),
    ),
  );
  check(states.join(",") === "1,0", "REWARD_LOCK_MISMATCH");
  check((await client.getBlock({ blockNumber: ledger.height })).hash === ledger.hash, "REORG");
  process.stdout.write(
    JSON.stringify({
      contract: ledger.contract,
      chainId: ledger.chainId,
      mode: publicHistory.mode,
      block: String(ledger.height),
      verifiedTransactions: entries.size + 1,
      rewardStatus: states,
      withdrawnUmec: 20,
      participation: publicHistory.participation,
    }) + "\n",
  );
} catch (error) {
  safeError(error);
}
