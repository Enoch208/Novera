import { checkoutAbi } from "@novera/protocol";
import { encodeFunctionData, type Hex } from "viem";
import { actionPreview, checkSimulation, requireMatch } from "./payment";
import type { Deployment } from "./offer";
import type { BuyerOperation, BuyerOrder, Success, Update } from "./status";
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
  result: Success,
  operation: Update,
  session: Session,
  allocation?: Hex,
) {
  let id: Hex;
  if (result.type === "paid") {
    const { order } = result;
    requireMatch(
      app.contract === order.contract &&
        session.address === order.buyer &&
        operation !== "close" &&
        operation !== "reclaimAvailable",
    );
    id = target(order, operation);
  } else {
    const { campaign, budget } = result;
    requireMatch(
      budget && campaign.owner === session.address && budget.campaignId === campaign.campaignId,
    );
    id = campaign.campaignId;
    if (operation === "withdraw") {
      const credit = budget.credits.find((c) => c.allocationId === allocation);
      requireMatch(credit && !credit.withdrawn);
      id = credit.allocationId;
    } else
      requireMatch(
        (operation === "close" && !budget.closed) ||
          (operation === "reclaimAvailable" && budget.closed && BigInt(budget.available) > 0n),
      );
  }
  const preview = actionPreview.parse(
    await request("transactions/preflight/" + operation + "/" + id, { csrf: session.csrfToken }),
  );
  checkSimulation(preview, app, session.address);
  const expected = encodeFunctionData({ abi: checkoutAbi, functionName: operation, args: [id] });
  requireMatch(preview.transaction.data === expected && preview.transaction.value === "0");
  return { operation, id, preview };
}
export type ActionReview = Awaited<ReturnType<typeof reviewAction>>;
