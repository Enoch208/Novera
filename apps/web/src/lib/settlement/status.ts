import { z } from "zod";
import { keccak256, stringToHex } from "viem";
import { amount, fundingReceipt, hash, walletAddress, type Deployment } from "./offer";
import { requireMatch } from "./payment";
import { CheckoutIssue, request, type Session } from "./wallet";

export const buyerOperation = z.enum([
  "confirmPickup",
  "cancel",
  "expirePickup",
  "finalize",
  "withdraw",
]);
export type BuyerOperation = z.infer<typeof buyerOperation>;
const followUp = z.object({ operation: buyerOperation, id: hash, hash: hash.optional() });
export const attempt = z.object({
  operation: z.enum(["fund", "pay"]),
  id: hash,
  wallet: walletAddress,
  contract: walletAddress,
  hash: hash.optional(),
  confirmed: z.literal(true).optional(),
  action: followUp.optional(),
  value: amount,
  deadline: amount,
});
export type Attempt = z.infer<typeof attempt>;
export const storageKey = (app: Deployment, code?: string) =>
  "novera:400:" + app.contract + ":" + (code ? keccak256(stringToHex(code)) : "fund");
export function resumeAttempt(key: string) {
  try {
    const parsed = attempt.safeParse(JSON.parse(sessionStorage.getItem(key) ?? "null"));
    if (parsed.success) return parsed.data;
  } catch {
    /* Handling a blocked storage write happens before wallet submission. */
  }
  return null;
}
export function saveAttempt(key: string, value: Attempt) {
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    throw new CheckoutIssue("STORAGE_UNAVAILABLE");
  }
}
export function clearAttempt(key: string) {
  try {
    sessionStorage.removeItem(key);
  } catch {
    /* A retained attempt can still be reconciled. */
  }
}
const campaign = z.object({
  campaignId: hash,
  item: z.string(),
  owner: walletAddress,
  deposit: amount,
  available: amount,
  remainingSlots: amount,
  fundingReceipt,
  closed: z.boolean(),
  reason: z.string().nullable(),
});
const order = z.object({
  orderId: hash,
  chainId: z.literal(400),
  contract: walletAddress,
  buyer: walletAddress,
  linkCommitment: hash,
  price: amount,
  status: z.enum(["paid", "holding", "cancelled", "expired", "refunded", "finalized"]),
  readyAt: amount.nullable(),
  pickup: z.object({ transaction: hash, unlockAt: amount }).nullable(),
  resolution: z.object({ transaction: hash }).nullable(),
  actions: z.array(z.object({ method: buyerOperation })),
  credits: z.array(
    z.object({
      kind: z.enum(["buyerRefund", "saleProceeds", "referralReward"]),
      amount,
      allocationId: hash,
      payee: walletAddress,
      withdrawn: z.object({ transaction: hash }).nullable(),
    }),
  ),
  payment: z.object({ transaction: hash, pickupBy: amount }),
  confirmationState: z.enum(["confirming", "confirmed"]),
});
export type BuyerOrder = z.infer<typeof order>;
const tracked = z.object({
  hash,
  id: hash,
  operation: z.union([buyerOperation, z.enum(["fund", "pay"])]),
  status: z.enum(["confirmed", "confirming", "reverted", "unseen", "pending"]),
});
export type Success =
  | { type: "funded"; campaign: z.infer<typeof campaign> }
  | { type: "paid"; order: z.infer<typeof order> };

export async function reconcile(
  app: Deployment,
  record: Attempt,
  session: Session,
  code?: string,
): Promise<Success | null> {
  const { id, operation, wallet } = record;
  requireMatch(app.contract === record.contract && wallet === session.address);
  const csrf = session.csrfToken;
  let verified;
  requireMatch(operation === (code ? "pay" : "fund") && (!record.action || operation === "pay"));
  const submitted = record.action ?? record;
  if (submitted.hash) {
    const { trackingId } = z.object({ trackingId: hash }).parse(
      await request("transactions", {
        body: { id: submitted.id, operation: submitted.operation, hash: submitted.hash },
        key: "track-" + submitted.hash,
        csrf,
      }),
    );
    const result = tracked.parse(await request("transactions/" + trackingId, { csrf }));
    requireMatch(result.id === submitted.id && result.operation === submitted.operation);
    if (result.status === "reverted")
      throw new CheckoutIssue(record.action ? "ACTION_REVERTED" : "REVERTED");
    if (result.status !== "confirmed") return null;
    verified = result.hash;
  }
  if (operation === "fund") {
    try {
      const result = campaign.parse(await request("campaigns/" + id, { csrf }));
      requireMatch(
        result.campaignId === id &&
          result.owner === wallet &&
          result.deposit === record.value &&
          (!verified || result.fundingReceipt.transaction === verified),
      );
      return { type: "funded", campaign: result };
    } catch (error) {
      if (error instanceof CheckoutIssue && error.message === "AWAITING_FUNDING") return null;
      throw error;
    }
  }
  const raw = await request("orders/" + id, { csrf });
  if (z.object({ status: z.literal("awaitingPayment") }).safeParse(raw).success) return null;
  const result = order.parse(raw);
  const payment = record.action ? record.hash : verified;
  requireMatch(
    result.orderId === id &&
      result.contract === app.contract &&
      result.price === record.value &&
      result.buyer === wallet &&
      code &&
      result.linkCommitment === keccak256(stringToHex(code)) &&
      (!payment || result.payment.transaction === payment),
  );
  if (result.confirmationState !== "confirmed") return null;
  if (record.action) {
    const { operation, id } = record.action;
    const proof =
      operation === "confirmPickup"
        ? result.pickup
        : operation === "withdraw"
          ? result.credits.find((c) => c.allocationId === id && c.payee === wallet)?.withdrawn
          : result.resolution;
    if (!proof) return null;
    requireMatch(!verified || proof.transaction === verified);
  }
  return { type: "paid", order: result };
}
