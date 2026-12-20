import { describe, expect, it } from "vitest";
import {
  encodeAbiParameters,
  padHex,
  parseAbiParameters,
  toEventSelector,
  toHex,
  type Hex,
  type Log,
} from "viem";
import {
  orderReceipt,
  settlementEvents,
  publicReceiptV1,
  readPublicReceiptV1,
} from "@novera/protocol";

const id = (n: number) => toHex(n, { size: 32 });
const contract = toHex(1, { size: 20 });
const owner = toHex(2, { size: 20 });
const buyer = toHex(3, { size: 20 });
const referrer = toHex(4, { size: 20 });
const orderId = id(5);
const campaignId = id(6);
const allocationId = id(7);
const amount = 2n ** 80n + 1n;

function event(
  name: (typeof settlementEvents)[number]["name"],
  block: number,
  indexed: Hex[],
  data: Hex,
  logIndex = 0,
): Log {
  const spec = settlementEvents.find((entry) => entry.name === name);
  if (!spec) throw new Error("Unknown event");
  return {
    address: contract,
    blockHash: id(block + 100),
    blockNumber: BigInt(block),
    transactionHash: id(block + 200),
    transactionIndex: 0,
    logIndex,
    removed: false,
    topics: [toEventSelector(spec), ...indexed.map((value) => padHex(value))],
    data,
  };
}

const funded = event(
  "CampaignFunded",
  1,
  [campaignId, owner],
  encodeAbiParameters(parseAbiParameters("bytes32, uint256"), [id(8), 10n]),
);
const paid = event(
  "OrderPaid",
  2,
  [orderId, campaignId, buyer],
  encodeAbiParameters(parseAbiParameters("address, bytes32, uint256, uint256, uint64"), [
    referrer,
    id(9),
    amount,
    2n,
    600n,
  ]),
);
const issued = event(
  "CreditIssued",
  3,
  [allocationId, orderId, buyer],
  encodeAbiParameters(parseAbiParameters("uint8, uint256"), [0, amount]),
);
const cancelled = event("OrderResolved", 3, [orderId, buyer], id(3), 1);
const expired = event("OrderResolved", 3, [orderId, referrer], id(4), 1);
const withdrawalData = (kind: number, value: bigint) =>
  encodeAbiParameters(parseAbiParameters("uint8, uint256"), [kind, value]);
const withdrawal = event("Withdrawal", 4, [allocationId, buyer], withdrawalData(0, amount));
const read = (...logs: Log[]) => orderReceipt(400, contract, orderId, logs);

describe("order receipts", () => {
  it("ignores other contracts, pending payments and removed payments", () => {
    expect(read(funded, { ...paid, address: referrer }, { ...paid, blockHash: null })).toBeNull();
    expect(read(funded, { ...paid, removed: true }, paid)).toBeNull();
  });

  it("replays cancellation once and preserves exact amounts through JSON", () => {
    const receipt = read(cancelled, paid, funded, issued, paid, issued);
    expect(JSON.parse(JSON.stringify(receipt))).toMatchObject({
      status: "cancelled",
      price: String(amount),
      pickup: null,
      credits: [{ kind: "buyerRefund", payee: buyer, amount: String(amount), withdrawn: null }],
    });
  });

  it("separates permissionless expiry from a later buyer withdrawal", () => {
    const logs = [funded, paid, issued, expired, withdrawal];
    expect(read(...logs)).toMatchObject({
      status: "expired",
      resolution: { actor: referrer },
      credits: [{ withdrawn: { transaction: withdrawal.transactionHash } }],
    });
    expect(read(...logs, { ...withdrawal, removed: true })?.credits[0]?.withdrawn).toBeNull();
  });

  it("requires a consistent block history", () => {
    const replacement = { ...paid, blockHash: id(88) };
    expect(() => read(funded, paid, replacement)).toThrow(/Conflicting blocks/);
    expect(read(funded, paid, replacement, { ...paid, removed: true })?.status).toBe("paid");
    expect(() => read(funded, paid, { ...paid, data: "0x" })).toThrow(/inconsistent/);
  });

  it("rejects missing funding, incomplete settlements and impossible transitions", () => {
    expect(() => read(paid)).toThrow(/Incomplete/);
    expect(() => read(funded, paid, expired)).toThrow(/Incomplete/);
    expect(() => read(funded, paid, issued)).toThrow(/Incomplete/);
    expect(() => read(funded, paid, issued, { ...cancelled, data: id(5) })).toThrow(/inconsistent/);
    expect(() => read(funded, paid, issued, { ...expired, data: id(3) })).toThrow(/inconsistent/);
  });

  it("checks the credit and withdrawal against the order and resolution transaction", () => {
    expect(() => read(funded, paid, { ...issued, transactionHash: id(444) }, expired)).toThrow();
    expect(() =>
      read(funded, paid, issued, expired, { ...withdrawal, data: withdrawalData(0, 1n) }),
    ).toThrow();
    expect(() =>
      read(funded, paid, issued, expired, { ...withdrawal, data: withdrawalData(1, amount) }),
    ).toThrow();
    expect(() => read(funded, paid, issued, expired, { ...withdrawal, data: "0x" })).toThrow();
    expect(() =>
      read(funded, paid, issued, expired, withdrawal, { ...withdrawal, logIndex: 1 }),
    ).toThrow();
  });
});

describe("redacted receipt reader", () => {
  const proof = read(funded, paid, issued, cancelled, withdrawal);
  if (!proof) throw Error("Missing fixture");
  const receipt = publicReceiptV1(
    proof,
    new Map([
      [2n, 200n],
      [3n, 300n],
      [4n, 400n],
    ]),
  );
  it("handles historical and confirmed receipts with exact large amounts", () => {
    expect(readPublicReceiptV1(receipt, contract)).toEqual(receipt);
    expect(
      readPublicReceiptV1({ ...receipt, confirmedThrough: "4", requiredConfirmations: 2 }, contract)
        .price,
    ).toBe(String(amount));
    expect(() => readPublicReceiptV1(receipt, buyer)).toThrow("INVALID_PUBLIC_RECEIPT");
  });
  it.each([
    { version: 2 },
    { chainId: 1 },
    { referrer },
    { buyer },
    { status: "expired" },
    { pickupBy: "300" },
    { price: "1" },
    { reward: "1e3" },
    { confirmedThrough: "4" },
    { requiredConfirmations: 2, confirmedThrough: "3" },
    { timeline: receipt.timeline.slice(0, -1) },
    { timeline: [...receipt.timeline].reverse() },
    { timeline: receipt.timeline.map((e) => ({ ...e, logIndex: 1 })) },
    { timeline: receipt.timeline.map((e) => ({ ...e, did: "private" })) },
    { credits: receipt.credits.map((c) => ({ ...c, issued: id(77) })) },
    { credits: receipt.credits.map((c) => ({ ...c, withdrawn: null })) },
  ])("rejects malformed or private fields in case %#", (patch) => {
    expect(() => readPublicReceiptV1({ ...receipt, ...patch }, contract)).toThrow(
      "INVALID_PUBLIC_RECEIPT",
    );
  });
});
