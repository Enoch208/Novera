import { expect, it } from "vitest";
import { getAddress, keccak256, stringToHex } from "viem";
import { readHistory, type OrderEvent } from "@/lib/settlement/history";
import type { BuyerOrder } from "@/lib/settlement/status";
import type { Deployment } from "@/lib/settlement/offer";

const contract = getAddress("0x" + "1".repeat(40));
const buyer = getAddress("0x" + "2".repeat(40));
const app: Deployment = { contract, chainId: 400, mode: "wallet", origin: "http://localhost:3040" };
const hash = (s: string) => keccak256(stringToHex(s));
const order: BuyerOrder = {
  orderId: hash("order"),
  chainId: 400,
  contract,
  buyer,
  linkCommitment: hash("link"),
  price: "200",
  status: "refunded",
  readyAt: null,
  payment: { transaction: hash("pay"), pickupBy: "1500" },
  pickup: { transaction: hash("collect"), unlockAt: "1600" },
  resolution: { transaction: hash("refund") },
  actions: [],
  confirmationState: "confirmed",
  credits: [
    {
      kind: "buyerRefund",
      payee: buyer,
      allocationId: hash("allocation"),
      amount: "200",
      withdrawn: { transaction: hash("withdraw") },
    },
  ],
};
function entry(name: OrderEvent["name"], tx: string, n: number, logIndex = 0): OrderEvent {
  return {
    name,
    transaction: hash(tx),
    block: String(n),
    logIndex,
    timestamp: String(1000 + n),
    kind: name === "Withdrawal" || name === "CreditIssued" ? "buyerRefund" : null,
  };
}
const pay = entry("OrderPaid", "pay", 1);
const pickup = entry("PickupConfirmed", "collect", 2);
const issued = entry("CreditIssued", "refund", 3, 1);
const refund = entry("OrderResolved", "refund", 3, 2);
const withdrawal = entry("Withdrawal", "withdraw", 4);
const receipt = {
  ...app,
  orderId: order.orderId,
  status: order.status,
  confirmedThrough: "4",
  timeline: [pay, pickup, issued, refund, withdrawal],
};
it("matches each transaction, including the separate credit log before the resolution", () => {
  expect(readHistory(receipt, app, order).timeline).toEqual(receipt.timeline);
});
it.each([
  { orderId: hash("other") },
  { mode: "meId" },
  { chainId: 1 },
  { contract: buyer },
  { status: "cancelled" },
  { confirmedThrough: "3" },
])("rejects stale or foreign evidence %j", (change) => {
  expect(() => readHistory({ ...receipt, ...change }, app, order)).toThrow();
});
it.each([
  ["missing credit", [pay, pickup, refund, withdrawal]],
  [
    "wrong beneficiary type",
    [pay, pickup, { ...issued, kind: "saleProceeds" }, refund, withdrawal],
  ],
  ["unknown payment", [{ ...pay, transaction: hash("wrong") }, pickup, issued, refund, withdrawal]],
  ["duplicate event", [pay, pickup, issued, refund, withdrawal, withdrawal]],
  [
    "separate block for credit",
    [pay, pickup, entry("CreditIssued", "refund", 2, 1), refund, withdrawal],
  ],
  ["credit after resolution", [pay, pickup, refund, { ...issued, logIndex: 3 }, withdrawal]],
  ["conflicting block times", [pay, pickup, { ...issued, timestamp: "1002" }, refund, withdrawal]],
  [
    "payout before settlement",
    [pay, pickup, entry("Withdrawal", "withdraw", 2, 1), issued, refund],
  ],
  ["late pickup", [pay, issued, refund, entry("PickupConfirmed", "collect", 3, 3), withdrawal]],
  ["invalid time", [pay, pickup, issued, refund, { ...withdrawal, timestamp: "9999999999999" }]],
] as const)("rejects %s", (_, timeline) => {
  expect(() => readHistory({ ...receipt, timeline }, app, order)).toThrow();
});
