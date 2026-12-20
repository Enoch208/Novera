import { metaEarthTestnetId, orderReceipt, settlementEvents, type Receipt } from "@novera/protocol";
import { isAddressEqual, parseAbi, parseEventLogs, type Address, type Hex, type Log } from "viem";

export const events = [
  ...settlementEvents,
  ...parseAbi(["event CampaignEnded(bytes32 indexed campaignId, address indexed actor)"]),
] as const;
export type Mined = Log<bigint, number, false>;
function reference({ blockNumber, transactionHash, logIndex }: Mined) {
  return { block: String(blockNumber), transaction: transactionHash, logIndex };
}
type Campaign = {
  funding: ReturnType<typeof reference>;
  campaignId: Hex;
  owner: Address;
  termsHash: Hex;
  fundedAtBlock: bigint;
  deposit: bigint;
  available: bigint;
  reserved: bigint;
  finalized: bigint;
  reclaimed: bigint;
  closed: boolean;
};
type Credit = {
  issued: ReturnType<typeof reference>;
  withdrawal: ReturnType<typeof reference> | null;
  allocationId: Hex;
  sourceId: Hex;
  payee: Address;
  kind: number;
  amount: bigint;
  withdrawn: Hex | null;
};
export function invariant(condition: unknown): asserts condition {
  if (!condition) throw new Error("LEDGER_MISMATCH");
}

export function uniqueLogs(address: Address, raw: readonly Log[]) {
  const unique = new Map<string, Mined>();
  const blocks = new Map<bigint, Hex>();
  for (const log of raw) {
    if (!isAddressEqual(log.address, address)) continue;
    invariant(
      !log.removed &&
        log.blockNumber !== null &&
        log.blockHash &&
        log.transactionHash &&
        log.logIndex !== null &&
        log.transactionIndex !== null,
    );
    const key = log.transactionHash + ":" + String(log.logIndex);
    const existing = unique.get(key);
    invariant(
      !existing ||
        (log.blockHash === existing.blockHash &&
          log.blockNumber === existing.blockNumber &&
          log.transactionIndex === existing.transactionIndex &&
          log.data === existing.data &&
          log.topics.join() === existing.topics.join()),
    );
    invariant(!blocks.has(log.blockNumber) || blocks.get(log.blockNumber) === log.blockHash);
    blocks.set(log.blockNumber, log.blockHash);
    unique.set(key, log as Mined);
  }
  return [...unique.values()].sort((a, b) =>
    a.blockNumber === b.blockNumber
      ? a.logIndex - b.logIndex
      : a.blockNumber < b.blockNumber
        ? -1
        : 1,
  );
}

export function project(address: Address, logs: Mined[]) {
  const decoded = parseEventLogs({ abi: events, logs, strict: true });
  invariant(decoded.length === logs.length);
  const campaigns = new Map<Hex, Campaign>();
  const funding = new Map<Hex, Log>();
  const orders = new Map<Hex, Log[]>();
  const credits = new Map<Hex, Credit>();
  function append(id: Hex, log: Log) {
    const group = orders.get(id);
    invariant(group);
    group.push(log);
  }
  let creditLiability = 0n;
  for (const [index, event] of decoded.entries()) {
    const log = logs[index];
    invariant(log);
    switch (event.eventName) {
      case "CampaignFunded": {
        const { campaignId, owner, termsHash, funding: deposit } = event.args;
        invariant(deposit > 0n && !campaigns.has(campaignId));
        campaigns.set(campaignId, {
          campaignId,
          owner,
          termsHash,
          fundedAtBlock: log.blockNumber,
          funding: reference(log),
          deposit,
          available: deposit,
          reserved: 0n,
          finalized: 0n,
          reclaimed: 0n,
          closed: false,
        });
        funding.set(campaignId, log);
        break;
      }
      case "CampaignEnded": {
        const campaign = campaigns.get(event.args.campaignId);
        invariant(campaign && !campaign.closed);
        campaign.closed = true;
        break;
      }
      case "OrderPaid": {
        const { orderId, campaignId } = event.args;
        const funded = funding.get(campaignId);
        invariant(funded && !orders.has(orderId) && !campaigns.get(campaignId)?.closed);
        orders.set(orderId, [funded, log]);
        break;
      }
      case "OrderResolved":
      case "PickupConfirmed":
        append(event.args.orderId, log);
        break;
      case "CreditIssued": {
        const { allocationId, kind, sourceId, amount, payee } = event.args;
        invariant(!credits.has(allocationId) && kind <= 3 && amount > 0n);
        credits.set(allocationId, {
          ...event.args,
          issued: reference(log),
          withdrawal: null,
          withdrawn: null,
        });
        creditLiability += amount;
        if (kind === 3) {
          const campaign = campaigns.get(sourceId);
          invariant(campaign?.closed && campaign.owner === payee);
          campaign.reclaimed += amount;
        } else append(sourceId, log);
        break;
      }
      case "Withdrawal": {
        const { allocationId, kind, payee, amount } = event.args;
        const credit = credits.get(allocationId);
        invariant(
          credit &&
            !credit.withdrawn &&
            credit.kind === kind &&
            credit.payee === payee &&
            credit.amount === amount,
        );
        credit.withdrawn = log.transactionHash;
        credit.withdrawal = reference(log);
        creditLiability -= amount;
        if (kind !== 3) append(credit.sourceId, log);
        break;
      }
    }
  }
  const receipts: Receipt[] = [];
  let paymentEscrow = 0n,
    rewardLiability = 0n;
  for (const [id, group] of orders) {
    const receipt = orderReceipt(metaEarthTestnetId, address, id, group);
    invariant(receipt);
    const campaign = campaigns.get(receipt.campaignId);
    invariant(campaign);
    if (!receipt.resolution) {
      campaign.reserved += BigInt(receipt.reward);
      paymentEscrow += BigInt(receipt.price);
    } else if (receipt.status === "finalized") campaign.finalized += BigInt(receipt.reward);
    receipts.push(receipt);
  }
  for (const c of campaigns.values()) {
    c.available = c.deposit - c.reserved - c.finalized - c.reclaimed;
    invariant(c.available >= 0n);
    rewardLiability += c.available + c.reserved;
  }
  return {
    campaigns: [...campaigns.values()],
    receipts,
    credits: [...credits.values()],
    paymentEscrow,
    rewardLiability,
    creditLiability,
  };
}
export type Ledger = ReturnType<typeof project>;
