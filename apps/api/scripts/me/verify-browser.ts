import {
  checkoutAbi,
  evmUnitsPerUmec as unit,
  walletBuyerTag,
  walletMerchantScope,
} from "@novera/protocol";
import evidence from "./browser-history.json" with { type: "json" };
import { recordedDeployment } from "../../src/ledger/hub.ts";
import { reconcile } from "../../src/ledger/sync.ts";
import { check, connect, hubTransport, hubBlockOne, safeError } from "./network.ts";

try {
  const transport = hubTransport(),
    client = connect(transport);
  const ledger = await reconcile(
    { transport, pin: recordedDeployment(), checkpoint: hubBlockOne, path: ":memory:" },
    "rebuild",
  );
  const { transactions } = evidence;
  check(
    transactions.length === 11 && new Set(transactions.map((t) => t.hash)).size === 11,
    "INCOMPLETE_HISTORY",
  );
  const entries = new Map(transactions.map((t) => [t.step, t]));
  const matches = (
    name: string,
    ref: { block: string; transaction: string } | null | undefined,
  ) => {
    const expected = entries.get(name);
    return !!ref && expected?.hash === ref.transaction && expected.block === ref.block;
  };
  function readOffer(name: string) {
    const campaign = ledger.campaigns.find((c) => matches("fund" + name, c.funding));
    const order = ledger.receipts.find((o) => matches("pay" + name, o.payment));
    check(
      campaign &&
        order &&
        order.campaignId === campaign.campaignId &&
        campaign.deposit === 2n * unit &&
        order.price === String(20n * unit) &&
        order.reward === String(unit) &&
        matches("pickup" + name, order.pickup),
      "BROWSER_HISTORY_MISMATCH",
    );
    return order;
  }
  const a = readOffer("A"),
    b = readOffer("B");
  check(
    a.status === "refunded" &&
      matches("refundA", a.resolution) &&
      b.status === "finalized" &&
      matches("settleB", b.resolution) &&
      a.buyer === b.buyer &&
      a.seller === b.seller &&
      a.referrer !== b.referrer &&
      a.campaignId !== b.campaignId,
    "WRONG_PARTIES_OR_OUTCOME",
  );
  for (const [name, order, kind, payee, amount] of [
    ["withdrawRefund", a, 0, a.buyer, 20n],
    ["withdrawProceeds", b, 1, b.seller, 20n],
    ["withdrawReward", b, 2, b.referrer, 1n],
  ] as const) {
    check(
      ledger.credits.some(
        (c) =>
          c.sourceId === order.orderId &&
          c.kind === kind &&
          c.payee === payee &&
          c.amount === amount * unit &&
          matches(name, c.withdrawal),
      ),
      "UNMATCHED_WITHDRAWAL",
    );
  }
  const scope = walletMerchantScope(a.seller);
  const blocks = [
    a.payment.block,
    a.resolution?.block,
    b.payment.block,
    b.resolution?.block,
    String(ledger.height),
  ];
  const statuses = await Promise.all(
    blocks.map((block) => {
      check(block, "INCOMPLETE_HISTORY");
      return client.readContract({
        address: ledger.contract,
        abi: checkoutAbi,
        functionName: "rewardStatus",
        args: [scope, walletBuyerTag(scope, a.buyer)],
        blockNumber: BigInt(block),
      });
    }),
  );
  check(statuses.join(",") === "1,0,1,3,3", "REWARD_LOCK_MISMATCH");
  check((await client.getBlock({ blockNumber: ledger.height })).hash === ledger.hash, "REORG");
  process.stdout.write(
    JSON.stringify({
      network: evidence.network,
      mode: evidence.mode,
      verifiedTransactions: 11,
      block: String(ledger.height),
      rewardStatus: statuses,
      withdrawnUmec: [20, 20, 1],
      distinctReferrers: true,
      offChainObservations: "Browser session recovery and refused quotes are not chain events.",
    }) + "\n",
  );
} catch (error) {
  safeError(error);
}
