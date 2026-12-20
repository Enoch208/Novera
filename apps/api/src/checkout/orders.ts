import {
  type SettlementAction,
  type Receipt,
  checkoutAbi,
  metaEarthTestnetId,
  orderReceipt,
  settlementEvents,
} from "@novera/protocol";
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
import { verifiedEventBlock } from "../ledger/calls.ts";
import { uniqueLogs } from "../ledger/project.ts";
import { verifyCall } from "./receipts.ts";

type Purchase = ReturnType<ReturnType<typeof openCheckoutStore>["purchase"]>;
export function action(from: Address, to: Address, method: SettlementAction, id: Hex) {
  const data = encodeFunctionData({ abi: checkoutAbi, functionName: method, args: [id] });
  return { method, transaction: { chainId: metaEarthTestnetId, from, to, value: "0", data } };
}

export function campaignActions(
  wallet: Address,
  address: Address,
  id: Hex,
  closed: boolean,
  available: bigint,
) {
  if (!closed) return [action(wallet, address, "close", id)];
  return available > 0n ? [action(wallet, address, "reclaimAvailable", id)] : [];
}

export function orderActions(
  wallet: Address,
  address: Address,
  receipt: Receipt,
  timestamp: bigint,
) {
  const { orderId: id, buyer, seller } = receipt;
  const actions: ReturnType<typeof action>[] = [];
  const allow = (name: SettlementAction) => actions.push(action(wallet, address, name, id));
  if (receipt.status === "paid") {
    if (timestamp >= BigInt(receipt.payment.pickupBy)) allow("expirePickup");
    else if (wallet === buyer) {
      allow("confirmPickup");
      allow("cancel");
    }
  }
  if (receipt.status === "holding" && receipt.pickup) {
    if (timestamp >= BigInt(receipt.pickup.unlockAt)) allow("finalize");
    else if (wallet === seller) allow("refund");
  }
  return actions;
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
  proofTimes?: Map<bigint, bigint>,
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
  const logs = [...funding, ...payment, ...pickup, ...resolution, ...credits, ...withdrawals];
  const receipt = orderReceipt(metaEarthTestnetId, address, id, logs);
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
  if (proofTimes) {
    const events = uniqueLogs(address, logs);
    const hashes = new Set(events.map((log) => log.transactionHash));
    // One campaign, payment, pickup, resolution and at most two withdrawals.
    consistent(hashes.size <= 6 && events.every((log) => log.blockNumber <= blockNumber));
    await Promise.all(
      [...hashes].map(async (hash) => {
        const expected = events.filter((log) => log.transactionHash === hash);
        const block = await verifiedEventBlock(client, address, expected, "order");
        proofTimes.set(block.blockNumber, block.timestamp);
      }),
    );
  }
  const actions = orderActions(wallet, address, receipt, timestamp);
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
    if (!credit.withdrawn && credit.payee === wallet)
      actions.push(action(wallet, address, "withdraw", credit.allocationId));
  }
  consistent((await client.getBlock({ blockNumber })).hash === blockHash);
  return { ...checked, ...receipt, confirmations: proof.confirmations, actions };
}
