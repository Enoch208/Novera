import { z } from "zod";
import { amount, deployment, hash, type Deployment } from "./offer";
import { requireMatch } from "./payment";
import type { BuyerOrder } from "./status";
import { assertWallet, browserWallet, request, type Session } from "./wallet";

const event = z.object({
  name: z.enum(["OrderPaid", "PickupConfirmed", "CreditIssued", "OrderResolved", "Withdrawal"]),
  kind: z.enum(["buyerRefund", "saleProceeds", "referralReward"]).nullable(),
  block: amount,
  logIndex: z.int().nonnegative(),
  timestamp: amount.refine((s) => BigInt(s) <= 8640000000000n),
  transaction: hash,
});
const history = deployment.extend({
  orderId: hash,
  status: z.string(),
  confirmedThrough: amount,
  timeline: z.array(event).min(1).max(7),
});
export type OrderEvent = z.infer<typeof event>;

// A later settlement or withdrawal needs a fresh order before the dashboard
// can offer any further actions. Never attach its time to an older receipt.
export function readHistory(raw: unknown, app: Deployment, order: BuyerOrder) {
  const data = history.parse(raw);
  requireMatch(
    data.contract === app.contract &&
      data.mode === app.mode &&
      data.orderId === order.orderId &&
      order.contract === app.contract &&
      data.status === order.status,
  );
  const resolution = data.timeline.find((item) => item.name === "OrderResolved");
  const expected = new Map<string, string>([["OrderPaid", order.payment.transaction]]);
  if (order.pickup) expected.set("PickupConfirmed", order.pickup.transaction);
  if (order.resolution) expected.set("OrderResolved", order.resolution.transaction);
  for (const c of order.credits) {
    requireMatch(order.resolution);
    expected.set("CreditIssued" + c.kind, order.resolution.transaction);
    if (c.withdrawn) expected.set("Withdrawal" + c.kind, c.withdrawn.transaction);
  }
  let previous: OrderEvent | undefined;
  for (const item of data.timeline) {
    const key = item.name + (item.kind ?? "");
    requireMatch(
      expected.get(key) === item.transaction && BigInt(item.block) <= BigInt(data.confirmedThrough),
    );
    if (item.name === "CreditIssued") {
      requireMatch(
        resolution && resolution.block === item.block && item.logIndex < resolution.logIndex,
      );
    }
    if (item.name === "Withdrawal") requireMatch(!expected.has("OrderResolved"));
    if (item.name !== "OrderPaid" && item.name !== "PickupConfirmed")
      requireMatch(!expected.has("PickupConfirmed"));
    expected.delete(key);
    if (previous)
      requireMatch(
        previous.block === item.block
          ? item.logIndex > previous.logIndex && previous.timestamp === item.timestamp
          : BigInt(previous.block) < BigInt(item.block) &&
              BigInt(previous.timestamp) <= BigInt(item.timestamp),
      );
    previous = item;
  }
  requireMatch(!expected.size && data.timeline[0]?.name === "OrderPaid");
  return data;
}

export async function loadOrderHistory(app: Deployment, session: Session, order: BuyerOrder) {
  const wallet = browserWallet();
  await assertWallet(wallet, session.address);
  const data = readHistory(
    await request("orders/" + order.orderId + "/history", { csrf: session.csrfToken }),
    app,
    order,
  );
  await assertWallet(wallet, session.address);
  return data;
}
