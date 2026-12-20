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

function match(ok: unknown): asserts ok {
  if (!ok) throw new CheckoutError(409, "TRANSACTION_MISMATCH");
}

export async function verifyCall(
  client: PublicClient,
  contract: Address,
  hash: Hex,
  expected: Intent,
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

// A wallet can reprice a pending transaction. A missing hash alone proves
// nothing. Look up the original intent and verify the new hash independently.
export async function reconcileTransaction(
  client: PublicClient,
  contract: Address,
  intent: Intent & { hash: Hex; fromBlock: string },
  head: bigint,
) {
  const original = await verifyCall(client, contract, intent.hash, intent, head);
  if (original.status === "unseen" || original.status === "pending") {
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
      const hash = matches[0]?.transactionHash;
      if (hash && hash !== intent.hash) {
        const replacement = await verifyCall(client, contract, hash, intent, head);
        if (replacement.status === "confirmed")
          return { ...replacement, submittedHash: intent.hash, hash };
      }
    }
  }
  return { ...original, hash: intent.hash };
}
