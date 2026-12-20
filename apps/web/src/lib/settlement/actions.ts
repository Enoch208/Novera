import { checkoutAbi } from "@novera/protocol";
import { encodeFunctionData, type Hex } from "viem";
import { actionPreview, checkSimulation, requireMatch } from "./payment";
import type { Deployment } from "./offer";
import type { BuyerOrder, Success, Update } from "./status";
import { request, type Session } from "./wallet";

export function refundCredit(order: BuyerOrder) {
  return order.credits.find(
    (c) => c.kind === "buyerRefund" && c.payee === order.buyer && c.amount === order.price,
  );
}

function target(
  order: BuyerOrder,
  operation: Exclude<Update, "close" | "reclaimAvailable">,
  session: Session,
): Hex {
  requireMatch(order.actions.some((a) => a.method === operation));
  if (operation === "withdraw") {
    const kind =
      order.buyer === session.address
        ? "buyerRefund"
        : order.seller === session.address
          ? "saleProceeds"
          : "referralReward";
    const credit = order.credits.find(
      (c) => c.kind === kind && c.payee === session.address && !c.withdrawn,
    );
    requireMatch(
      credit && credit.amount === (kind === "referralReward" ? order.reward : order.price),
    );
    return credit.allocationId;
  }
  if (operation === "refund") requireMatch(order.seller === session.address);
  if (operation === "confirmPickup" || operation === "cancel")
    requireMatch(order.buyer === session.address);
  requireMatch(
    operation === "finalize" || operation === "refund"
      ? order.status === "holding"
      : order.status === "paid",
  );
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
        [order.buyer, order.seller, order.referrer].includes(session.address) &&
        operation !== "close" &&
        operation !== "reclaimAvailable",
    );
    id = target(order, operation, session);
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
