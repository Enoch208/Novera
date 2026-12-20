import { checkoutAbi } from "@novera/protocol";
import { encodeFunctionData, type Hex } from "viem";
import { actionPreview, checkSimulation, requireMatch } from "./payment";
import type { Deployment } from "./offer";
import type { BuyerOperation, BuyerOrder } from "./status";
import { request, type Session } from "./wallet";

export function refundCredit(order: BuyerOrder) {
  return order.credits.find(
    (c) => c.kind === "buyerRefund" && c.payee === order.buyer && c.amount === order.price,
  );
}

function target(order: BuyerOrder, operation: BuyerOperation): Hex {
  requireMatch(order.actions.some((a) => a.method === operation));
  if (operation === "withdraw") {
    const refund = refundCredit(order);
    requireMatch(refund && !refund.withdrawn);
    return refund.allocationId;
  }
  requireMatch(operation === "finalize" ? order.status === "holding" : order.status === "paid");
  return order.orderId;
}

export async function reviewAction(
  app: Deployment,
  order: BuyerOrder,
  operation: BuyerOperation,
  session: Session,
) {
  requireMatch(app.contract === order.contract && session.address === order.buyer);
  const id = target(order, operation);
  const preview = actionPreview.parse(
    await request("transactions/preflight/" + operation + "/" + id, { csrf: session.csrfToken }),
  );
  checkSimulation(preview, app, order.buyer);
  const expected = encodeFunctionData({ abi: checkoutAbi, functionName: operation, args: [id] });
  requireMatch(preview.transaction.data === expected && preview.transaction.value === "0");
  return { operation, id, preview };
}
export type ActionReview = Awaited<ReturnType<typeof reviewAction>>;
