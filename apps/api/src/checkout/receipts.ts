import { verifySettlementCall } from "../ledger/calls.ts";
import { events as ledgerEvents, uniqueLogs } from "../ledger/project.ts";
import type { SettlementAction } from "@novera/protocol";
import { metaEarthTestnetId, settlementEvents } from "@novera/protocol";
import {
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
  isAddressEqual,
  keccak256,
  parseEventLogs,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { CheckoutError } from "./store.ts";

export type Intent = {
  operation: "fund" | "pay";
  id: Hex;
  campaignId: Hex;
  wallet: Address;
  value: string;
  dataHash: Hex;
  termsHash: Hex;
};

export type ActionIntent = Pick<Intent, "id" | "wallet" | "dataHash" | "value"> & {
  operation: SettlementAction;
};

function match(ok: unknown): asserts ok {
  if (!ok) throw new CheckoutError(409, "TRANSACTION_MISMATCH");
}

export async function verifyCall(
  client: PublicClient,
  contract: Address,
  hash: Hex,
  expected: Intent | ActionIntent,
  head: bigint,
) {
  const tx = await client.getTransaction({ hash }).catch((error: unknown) => {
    if (!(error instanceof TransactionNotFoundError)) throw error;
  });
  if (!tx) return { status: "unseen" } as const;
  match(
    tx.hash === hash &&
      tx.chainId === metaEarthTestnetId &&
      tx.to &&
      isAddressEqual(tx.to, contract) &&
      isAddressEqual(tx.from, expected.wallet) &&
      tx.value === BigInt(expected.value) &&
      keccak256(tx.input) === expected.dataHash,
  );
  if (typeof tx.blockNumber !== "bigint" || tx.blockNumber > head)
    return { status: "pending" } as const;
  const receipt = await client.getTransactionReceipt({ hash }).catch((error: unknown) => {
    if (!(error instanceof TransactionReceiptNotFoundError)) throw error;
  });
  if (!receipt) return { status: "pending" } as const;
  const { blockHash, blockNumber } = receipt;
  match(
    receipt.transactionHash === hash &&
      receipt.to &&
      isAddressEqual(receipt.to, contract) &&
      isAddressEqual(receipt.from, expected.wallet),
  );
  if (
    tx.blockHash !== blockHash ||
    tx.blockNumber !== blockNumber ||
    (await client.getBlock({ blockNumber })).hash !== blockHash
  ) {
    throw new CheckoutError(503, "CHAIN_UNAVAILABLE");
  }
  // ME Hub can omit effectiveGasPrice for a mined legacy transaction.
  const gasPrice =
    typeof receipt.effectiveGasPrice === "bigint"
      ? receipt.effectiveGasPrice
      : tx.type === "legacy"
        ? tx.gasPrice
        : undefined;
  const details = {
    block: String(blockNumber),
    blockHash,
    confirmations: String(head - blockNumber + 1n),
    gasUsed: String(receipt.gasUsed),
    gasPrice: gasPrice == null ? null : String(gasPrice),
  };
  if (receipt.status === "reverted") return { status: "reverted", ...details } as const;
  if (!("campaignId" in expected)) {
    match(Object.is(receipt.status, "success"));
    try {
      const logs = uniqueLogs(contract, receipt.logs);
      verifySettlementCall(contract, tx, receipt, logs);
      const last = logs.at(-1);
      match(last);
      return { status: "confirmed", ...details, logIndex: last.logIndex } as const;
    } catch {
      throw new CheckoutError(409, "TRANSACTION_MISMATCH");
    }
  }
  const logs = receipt.logs.filter(
    (log) =>
      !log.removed &&
      log.blockHash === blockHash &&
      log.transactionHash === hash &&
      isAddressEqual(log.address, contract),
  );
  const events = parseEventLogs({ abi: settlementEvents, logs, strict: true });
  const event = events[0];
  match(
    Object.is(receipt.status, "success") &&
      events.length === 1 &&
      event &&
      (expected.operation === "fund"
        ? event.eventName === "CampaignFunded" &&
          event.args.campaignId === expected.id &&
          event.args.termsHash === expected.termsHash &&
          isAddressEqual(event.args.owner, expected.wallet) &&
          event.args.funding === tx.value
        : event.eventName === "OrderPaid" &&
          event.args.orderId === expected.id &&
          event.args.campaignId === expected.campaignId &&
          isAddressEqual(event.args.buyer, expected.wallet) &&
          event.args.price === tx.value),
  );
  return { status: "confirmed", ...details, logIndex: event.logIndex } as const;
}

// A credit can be withdrawn once and an order can have only one terminal
// event. Multiple reclaims are legitimate, so never infer a reclaim by ID.
async function recentAction(
  client: PublicClient,
  contract: Address,
  intent: ActionIntent,
  head: bigint,
) {
  const { operation, id, wallet } = intent;
  if (operation === "reclaimAvailable") return;
  const [, , picked, resolved, , withdrawn, ended] = ledgerEvents;
  const bounds = {
    address: contract,
    fromBlock: head > 1499n ? head - 1499n : 0n,
    toBlock: head,
    strict: true,
  } as const;
  const logs =
    operation === "confirmPickup"
      ? await client.getLogs({ ...bounds, event: picked, args: { orderId: id, buyer: wallet } })
      : operation === "withdraw"
        ? await client.getLogs({
            ...bounds,
            event: withdrawn,
            args: { allocationId: id, payee: wallet },
          })
        : operation === "close"
          ? await client.getLogs({
              ...bounds,
              event: ended,
              args: { campaignId: id, actor: wallet },
            })
          : await client.getLogs({
              ...bounds,
              event: resolved,
              args: { orderId: id, actor: wallet },
            });
  const matches = logs.filter((entry) => !entry.removed);
  if (matches.length > 1) throw new CheckoutError(503, "CHAIN_UNAVAILABLE");
  return matches[0]?.transactionHash;
}

// A wallet can reprice a pending transaction. A missing hash alone proves
// nothing. Look up the original intent and verify the new hash independently.
export async function reconcileTransaction(
  client: PublicClient,
  contract: Address,
  intent: ((Intent & { fromBlock: string }) | ActionIntent) & { hash: Hex },
  head: bigint,
) {
  const original = await verifyCall(client, contract, intent.hash, intent, head);
  if (original.status === "unseen" || original.status === "pending") {
    if (!("campaignId" in intent)) {
      const hash = await recentAction(client, contract, intent, head);
      if (hash && hash !== intent.hash) {
        try {
          const replacement = await verifyCall(client, contract, hash, intent, head);
          if (replacement.status === "confirmed")
            return { ...replacement, submittedHash: intent.hash, hash };
        } catch (error) {
          // A different method or a forwarded call may have resolved the order.
          // Neither is evidence the tracked wallet submitted this direct call.
          if (!(error instanceof CheckoutError && error.message === "TRANSACTION_MISMATCH"))
            throw error;
        }
      }
      return { ...original, hash: intent.hash };
    }
    const hash = await checkoutHash(client, contract, intent, head);
    if (hash && hash !== intent.hash) {
      const replacement = await verifyCall(client, contract, hash, intent, head);
      if (replacement.status === "confirmed")
        return { ...replacement, submittedHash: intent.hash, hash };
    }
  }
  return { ...original, hash: intent.hash };
}

// A tab can close before a wallet returns a hash. Find only the event for
// this permit. Callers must verify the complete transaction and receipt.
export async function checkoutHash(
  client: PublicClient,
  contract: Address,
  intent: Intent & { fromBlock: string },
  head: bigint,
) {
  const [funded, paid] = settlementEvents;
  const fromBlock = BigInt(intent.fromBlock);
  // Signed checkout permits last at most two minutes. Bound the RPC query
  // even for an old order and keep the status unknown if no event matches.
  const toBlock = head < fromBlock + 1499n ? head : fromBlock + 1499n;
  if (fromBlock <= toBlock) {
    const range = { address: contract, fromBlock, toBlock };
    const events =
      intent.operation === "fund"
        ? await client.getLogs({ ...range, event: funded, args: { campaignId: intent.id } })
        : await client.getLogs({ ...range, event: paid, args: { orderId: intent.id } });
    const matches = events.filter((event) => !event.removed);
    if (matches.length > 1) throw new CheckoutError(503, "CHAIN_UNAVAILABLE");
    return matches[0]?.transactionHash;
  }
}
