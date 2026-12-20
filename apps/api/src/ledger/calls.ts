import { checkoutAbi, hashCampaignTerms, metaEarthTestnetId } from "@novera/protocol";
import {
  decodeFunctionData,
  isAddressEqual,
  parseEventLogs,
  type Address,
  type PublicClient,
  type Transaction,
  type TransactionReceipt,
} from "viem";
import { events, invariant, uniqueLogs, type Mined } from "./project.ts";

// For a direct call the outer signer, method and native value must match the
// settlement's events. A smart wallet can forward multiple calls in one tx.
// Its outer signer and value do not identify the inner payees or amounts.
export function verifySettlementCall(
  address: Address,
  tx: Transaction,
  receipt: TransactionReceipt,
  logs: Mined[],
) {
  invariant(
    tx.hash === receipt.transactionHash &&
      tx.blockHash === receipt.blockHash &&
      tx.blockNumber === receipt.blockNumber &&
      tx.transactionIndex === receipt.transactionIndex &&
      tx.chainId === metaEarthTestnetId &&
      isAddressEqual(receipt.from, tx.from) &&
      (tx.to === null ? receipt.to === null : receipt.to && isAddressEqual(tx.to, receipt.to)),
  );
  invariant(
    logs.length > 0 &&
      logs.every(
        (log) =>
          log.transactionHash === tx.hash &&
          log.transactionIndex === tx.transactionIndex &&
          log.blockHash === tx.blockHash &&
          log.blockNumber === tx.blockNumber &&
          isAddressEqual(log.address, address),
      ),
  );
  if (!tx.to || !isAddressEqual(tx.to, address)) return;
  let call;
  try {
    call = decodeFunctionData({ abi: checkoutAbi, data: tx.input });
  } catch {
    throw Error("LEDGER_MISMATCH");
  }
  const decoded = parseEventLogs({ abi: events, logs, strict: true });
  const last = decoded.at(-1);
  invariant(last && decoded.length === logs.length);
  if (call.functionName === "createCampaign") {
    const [terms, permit] = call.args;
    invariant(
      last.eventName === "CampaignFunded" &&
        logs.length === 1 &&
        terms.campaignId === last.args.campaignId &&
        terms.owner === last.args.owner &&
        isAddressEqual(terms.owner, tx.from) &&
        permit.owner === terms.owner &&
        hashCampaignTerms(terms) === last.args.termsHash &&
        permit.termsHash === last.args.termsHash &&
        permit.fundingAmount === tx.value &&
        last.args.funding === tx.value,
    );
    return;
  }
  if (call.functionName === "pay") {
    const [order] = call.args;
    invariant(
      last.eventName === "OrderPaid" &&
        logs.length === 1 &&
        last.args.campaignId === order.campaignId &&
        last.args.orderId === order.orderId &&
        last.args.buyer === order.buyer &&
        isAddressEqual(order.buyer, tx.from) &&
        last.args.referrer === order.referrer &&
        last.args.linkCommitment === order.linkCommitment &&
        last.args.price === tx.value &&
        order.price === tx.value &&
        order.reward === last.args.reward,
    );
    return;
  }
  invariant(tx.value === 0n);
  const [id] = call.args;
  switch (call.functionName) {
    case "confirmPickup":
      invariant(
        logs.length === 1 &&
          last.eventName === "PickupConfirmed" &&
          last.args.orderId === id &&
          isAddressEqual(last.args.buyer, tx.from),
      );
      return;
    case "close":
      invariant(
        logs.length === 1 &&
          last.eventName === "CampaignEnded" &&
          last.args.campaignId === id &&
          isAddressEqual(last.args.actor, tx.from),
      );
      return;
    case "reclaimAvailable":
      invariant(
        logs.length === 1 &&
          last.eventName === "CreditIssued" &&
          last.args.sourceId === id &&
          last.args.kind === 3 &&
          isAddressEqual(last.args.payee, tx.from),
      );
      return;
    case "withdraw":
      invariant(
        logs.length === 1 &&
          last.eventName === "Withdrawal" &&
          last.args.allocationId === id &&
          isAddressEqual(last.args.payee, tx.from),
      );
      return;
    case "cancel":
    case "expirePickup":
    case "refund":
    case "finalize": {
      const status = { cancel: 3, expirePickup: 4, refund: 5, finalize: 6 }[call.functionName];
      invariant(
        last.eventName === "OrderResolved" &&
          last.args.orderId === id &&
          last.args.status === status &&
          isAddressEqual(last.args.actor, tx.from) &&
          logs.length === (status === 6 ? 3 : 2) &&
          decoded
            .slice(0, -1)
            .every(
              (e) => e.eventName === "CreditIssued" && e.args.sourceId === id && e.args.kind !== 3,
            ),
      );
      return;
    }
    default:
      throw Error("LEDGER_MISMATCH");
  }
}

// Compare a log query with the successful receipt in its canonical block.
// A query filtered to one order can omit other calls from a smart wallet.
export async function verifiedEventBlock(
  client: PublicClient,
  address: Address,
  expected: Mined[],
  scope: "contract" | "order",
) {
  const [first] = expected;
  invariant(first);
  const { transactionHash: hash, blockNumber } = first;
  const [receipt, transaction, block] = await Promise.all([
    client.getTransactionReceipt({ hash }),
    client.getTransaction({ hash }),
    client.getBlock({ blockNumber }),
  ]);
  invariant(
    receipt.status === "success" &&
      receipt.transactionHash === hash &&
      receipt.blockNumber === blockNumber &&
      block.number === blockNumber &&
      block.hash === receipt.blockHash &&
      block.transactions.includes(hash),
  );
  const actual = uniqueLogs(address, receipt.logs);
  verifySettlementCall(address, transaction, receipt, actual);
  invariant(
    (scope === "order" || actual.length === expected.length) &&
      uniqueLogs(address, [...expected, ...actual]).length === actual.length,
  );
  return { blockNumber, timestamp: block.timestamp };
}
