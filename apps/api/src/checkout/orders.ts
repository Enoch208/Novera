import { checkoutAbi, metaEarthTestnetId, orderReceipt, settlementEvents } from "@novera/protocol";
import {
  encodeFunctionData,
  keccak256,
  stringToHex,
  zeroAddress,
  type Address,
  type Hex,
  type Log,
  type PublicClient,
} from "viem";
import { CheckoutError, type openCheckoutStore } from "./store.ts";
import type { Snapshot } from "./chain.ts";
import { verifyCall } from "./receipts.ts";

type Purchase = ReturnType<ReturnType<typeof openCheckoutStore>["purchase"]>;
type Action =
  | "confirmPickup"
  | "cancel"
  | "expirePickup"
  | "refund"
  | "finalize"
  | "withdraw"
  | "close"
  | "reclaimAvailable";
export function action(from: Address, to: Address, method: Action, id: Hex) {
  const data = encodeFunctionData({ abi: checkoutAbi, functionName: method, args: [id] });
  return { method, transaction: { chainId: metaEarthTestnetId, from, to, value: "0", data } };
}

function consistent(ok: unknown): asserts ok {
  if (!ok) throw new CheckoutError(503, "SETTLEMENT_MISMATCH");
}

export async function orderView(
  client: PublicClient,
  address: Address,
  wallet: Address,
  expected: Purchase,
  snapshot: Snapshot,
) {
  const { blockNumber, blockHash, timestamp } = snapshot;
  const { id, campaignId, referrer, seller, wallet: buyer } = expected;
  const at = { address, abi: checkoutAbi, blockNumber };
  const [purchase, campaign] = await client.readContract({
    ...at,
    functionName: "order",
    args: [id],
  });
  const checked = { blockNumber: String(blockNumber), timestamp: String(timestamp) };
  if (purchase.status === 0)
    return { ...checked, orderId: id, status: "awaitingPayment", actions: [] };
  consistent(campaign === campaignId && buyer === purchase.buyer && referrer === purchase.referrer);
  // Limit each query to a provider-friendly block range. The funding permit and
  // checkout quote each provide a lower bound for their own event searches.
  async function range(
    from: bigint,
    to: bigint,
    load: (bounds: { address: Address; fromBlock: bigint; toBlock: bigint }) => Promise<Log[]>,
  ) {
    const logs: Log[] = [];
    for (let start = from; start <= to; start += 2000n) {
      const end = start + 1999n;
      logs.push(...(await load({ address, fromBlock: start, toBlock: end < to ? end : to })));
    }
    return logs;
  }
  const [funded, paid, picked, resolved, issued, withdrawn] = settlementEvents;
  const orderStart = BigInt(expected.fromBlock);
  const [funding, payment, pickup, resolution, credits] = await Promise.all([
    range(BigInt(expected.fundingBlock), orderStart, (b) =>
      client.getLogs<typeof funded>({ ...b, event: funded, args: { campaignId } }),
    ),
    range(orderStart, blockNumber, (b) =>
      client.getLogs<typeof paid>({ ...b, event: paid, args: { orderId: id } }),
    ),
    range(orderStart, blockNumber, (b) =>
      client.getLogs<typeof picked>({ ...b, event: picked, args: { orderId: id } }),
    ),
    range(orderStart, blockNumber, (b) =>
      client.getLogs<typeof resolved>({ ...b, event: resolved, args: { orderId: id } }),
    ),
    range(orderStart, blockNumber, (b) =>
      client.getLogs<typeof issued>({ ...b, event: issued, args: { sourceId: id } }),
    ),
  ]);
  const allocations = credits.map((log) => log.topics[1]).filter((v): v is Hex => !!v);
  const withdrawals = allocations.length
    ? await range(orderStart, blockNumber, (b) =>
        client.getLogs<typeof withdrawn>({
          ...b,
          event: withdrawn,
          args: { allocationId: allocations },
        }),
      )
    : [];
  const receipt = orderReceipt(metaEarthTestnetId, address, id, [
    ...funding,
    ...payment,
    ...pickup,
    ...resolution,
    ...credits,
    ...withdrawals,
  ]);
  consistent(
    receipt &&
      receipt.termsHash === expected.termsHash &&
      receipt.seller === seller &&
      receipt.buyer === buyer &&
      receipt.referrer === referrer &&
      receipt.campaignId === campaignId &&
      receipt.linkCommitment === keccak256(stringToHex(expected.code)) &&
      receipt.status ===
        ["unused", "paid", "holding", "cancelled", "expired", "refunded", "finalized"][
          purchase.status
        ] &&
      receipt.payment.pickupBy === String(purchase.pickupBy) &&
      BigInt(receipt.pickup?.unlockAt ?? 0) === purchase.unlockAt,
  );
  const proof = await verifyCall(
    client,
    address,
    receipt.payment.transaction,
    expected,
    blockNumber,
  );
  consistent(proof.status === "confirmed");
  const actions: ReturnType<typeof action>[] = [];
  const allow = (name: Action, source = id) => actions.push(action(wallet, address, name, source));
  if (receipt.status === "paid") {
    if (timestamp >= purchase.pickupBy) allow("expirePickup");
    else if (wallet === buyer) {
      allow("confirmPickup");
      allow("cancel");
    }
  }
  if (receipt.status === "holding") {
    if (timestamp >= purchase.unlockAt) allow("finalize");
    else if (wallet === seller) allow("refund");
  }
  for (const credit of receipt.credits) {
    const [payee, , amount] = await client.readContract({
      ...at,
      functionName: "credits",
      args: [credit.allocationId],
    });
    consistent(
      credit.withdrawn
        ? payee === zeroAddress && amount === 0n
        : payee === credit.payee && amount === BigInt(credit.amount),
    );
    if (!credit.withdrawn && credit.payee === wallet) allow("withdraw", credit.allocationId);
  }
  consistent((await client.getBlock({ blockNumber })).hash === blockHash);
  return { ...checked, ...receipt, confirmations: proof.confirmations, actions };
}
