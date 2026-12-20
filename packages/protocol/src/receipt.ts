import {
  isAddressEqual,
  parseAbi,
  parseEventLogs,
  toEventSelector,
  type Address,
  type Hex,
  type Log,
} from "viem";

export const settlementEvents = parseAbi([
  "event CampaignFunded(bytes32 indexed campaignId, address indexed owner, bytes32 termsHash, uint256 funding)",
  "event OrderPaid(bytes32 indexed orderId, bytes32 indexed campaignId, address indexed buyer, address referrer, bytes32 linkCommitment, uint256 price, uint256 reward, uint64 pickupBy)",
  "event PickupConfirmed(bytes32 indexed orderId, address indexed buyer, uint64 unlockAt)",
  "event OrderResolved(bytes32 indexed orderId, address indexed actor, uint8 status)",
  "event CreditIssued(bytes32 indexed allocationId, bytes32 indexed sourceId, address indexed payee, uint8 kind, uint256 amount)",
  "event Withdrawal(bytes32 indexed allocationId, address indexed payee, uint8 kind, uint256 amount)",
]);

type MinedLog = Log<bigint, number, false>;
const selectors = new Set(settlementEvents.map((event) => toEventSelector(event)));

function isMined(log: Log): log is MinedLog {
  return (
    log.blockHash != null &&
    log.blockNumber != null &&
    log.logIndex != null &&
    log.transactionHash != null &&
    log.transactionIndex != null
  );
}

function canonicalLogs(contract: Address, logs: readonly Log[]) {
  const entries = new Map<string, MinedLog>();
  const removed = new Set<string>();
  for (const log of logs) {
    if (!isAddressEqual(log.address, contract) || !isMined(log)) continue;
    const key = `${log.blockHash}:${log.logIndex}`;
    if (log.removed) {
      removed.add(key);
      continue;
    }
    const previous = entries.get(key);
    if (previous) {
      check(
        previous.transactionHash === log.transactionHash &&
          previous.blockNumber === log.blockNumber &&
          previous.data === log.data &&
          previous.topics.join() === log.topics.join(),
      );
    }
    entries.set(key, log);
  }
  for (const key of removed) entries.delete(key);
  const blocks = new Map<bigint, Hex>();
  for (const log of entries.values()) {
    const hash = blocks.get(log.blockNumber);
    if (hash && hash !== log.blockHash) throw new Error("Conflicting blocks. Refresh the receipt.");
    blocks.set(log.blockNumber, log.blockHash);
  }
  const relevant = [...entries.values()].filter(
    (log) => log.topics[0] && selectors.has(log.topics[0]),
  );
  const decoded = parseEventLogs({ abi: settlementEvents, logs: relevant, strict: true });
  // A malformed settlement event must not silently turn a withdrawal into an unpaid credit.
  check(decoded.length === relevant.length);
  return decoded.sort((a, b) =>
    a.blockNumber === b.blockNumber
      ? a.logIndex - b.logIndex
      : a.blockNumber < b.blockNumber
        ? -1
        : 1,
  );
}

function reference(log: MinedLog) {
  return {
    block: String(log.blockNumber),
    transaction: log.transactionHash,
    logIndex: log.logIndex,
  };
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("Incomplete or inconsistent order history.");
}

const outcomes = { 3: "cancelled", 4: "expired", 5: "refunded", 6: "finalized" } as const;
const reasons = ["buyerRefund", "saleProceeds", "referralReward"] as const;

/** Rebuild from this chain's mined deployment logs, including the campaign funding event. */
export function orderReceipt(
  chainId: number,
  contract: Address,
  orderId: Hex,
  logs: readonly Log[],
) {
  const events = canonicalLogs(contract, logs);
  const key = orderId.toLowerCase();
  const paid = events
    .filter((e) => e.eventName === "OrderPaid")
    .filter((e) => e.args.orderId === key);
  const payment = paid[0];
  if (!payment) return null;
  check(paid.length === 1);
  const { campaignId, buyer, referrer, price, reward, pickupBy, linkCommitment } = payment.args;
  const campaigns = events
    .filter((e) => e.eventName === "CampaignFunded")
    .filter((e) => e.args.campaignId === campaignId);
  const campaign = campaigns[0];
  check(campaign && campaigns.length === 1 && events.indexOf(campaign) < events.indexOf(payment));
  const seller = campaign.args.owner;
  const pickups = events
    .filter((e) => e.eventName === "PickupConfirmed")
    .filter((e) => e.args.orderId === key);
  const resolutions = events
    .filter((e) => e.eventName === "OrderResolved")
    .filter((e) => e.args.orderId === key);
  check(pickups.length <= 1 && resolutions.length <= 1);
  const pickup = pickups[0];
  if (pickup)
    check(pickup.args.buyer === buyer && events.indexOf(pickup) > events.indexOf(payment));
  const resolution = resolutions[0];
  const status = resolution
    ? outcomes[resolution.args.status as keyof typeof outcomes]
    : pickup
      ? "holding"
      : "paid";
  if (resolution) {
    check(status && events.indexOf(resolution) > events.indexOf(pickup ?? payment));
    check(Boolean(pickup) === (status === "refunded" || status === "finalized"));
    if (status === "refunded") check(resolution.args.actor === seller);
    if (status === "cancelled") check(resolution.args.actor === buyer);
  }

  const expected: readonly (0 | 1 | 2)[] = status === "finalized" ? [1, 2] : resolution ? [0] : [];
  const issued = events
    .filter((e) => e.eventName === "CreditIssued")
    .filter((e) => e.args.sourceId === key && e.args.kind !== 3);
  check(issued.length === expected.length);
  const withdrawals = events.filter((e) => e.eventName === "Withdrawal");
  const credits = expected.map((kind) => {
    const event = issued.find((e) => e.args.kind === kind);
    check(
      event &&
        resolution &&
        event.transactionHash === resolution.transactionHash &&
        event.blockHash === resolution.blockHash &&
        event.logIndex < resolution.logIndex,
    );
    const { allocationId, payee, amount } = event.args;
    check(payee === [buyer, seller, referrer][kind] && amount === (kind === 2 ? reward : price));
    const matches = withdrawals.filter((e) => e.args.allocationId === allocationId);
    check(matches.length <= 1);
    const withdrawal = matches[0];
    if (withdrawal) {
      check(
        withdrawal.args.payee === payee &&
          withdrawal.args.kind === kind &&
          withdrawal.args.amount === amount &&
          events.indexOf(withdrawal) > events.indexOf(resolution),
      );
    }
    return {
      allocationId,
      kind: reasons[kind],
      payee,
      amount: String(amount),
      issued: reference(event),
      withdrawn: withdrawal ? reference(withdrawal) : null,
    };
  });
  return {
    chainId,
    contract,
    orderId: payment.args.orderId,
    campaignId,
    termsHash: campaign.args.termsHash,
    buyer,
    seller,
    referrer,
    linkCommitment,
    price: String(price),
    reward: String(reward),
    status,
    payment: { ...reference(payment), pickupBy: String(pickupBy) },
    pickup: pickup ? { ...reference(pickup), unlockAt: String(pickup.args.unlockAt) } : null,
    resolution: resolution ? { ...reference(resolution), actor: resolution.args.actor } : null,
    credits,
  };
}
