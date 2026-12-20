import { z } from "zod";
import { referralCode } from "@novera/protocol";
import { keccak256, stringToHex, type Hex } from "viem";
import { amount, fundingReceipt, hash, walletAddress, type Deployment } from "./offer";
import { readBudget, type Budget } from "./budget";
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
const orderOperation = buyerOperation.or(z.literal("refund"));
const operationName = z.union([orderOperation, z.enum(["close", "reclaimAvailable"])]);
export type Update = z.infer<typeof operationName>;
const followUp = z.object({
  operation: operationName,
  prior: amount.optional(),
  id: hash,
  hash: hash.optional(),
});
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
const campaign = z
  .object({
    campaignId: hash,
    item: z.string().min(1).max(120),
    price: amount.refine((v) => BigInt(v) > 0n),
    reward: amount.refine((v) => BigInt(v) > 0n),
    pickupSeconds: z.int().positive(),
    pickupNote: z.string().max(160).optional(),
    holdSeconds: z.int().positive(),
    endsAt: amount,
    owner: walletAddress,
    deposit: amount,
    available: amount,
    remainingSlots: amount,
    fundingReceipt,
    closed: z.boolean(),
    reason: z.enum(["CAMPAIGN_ENDED", "BUDGET_EXHAUSTED"]).nullable(),
  })
  .refine(
    (c) =>
      BigInt(c.reward) > 0n &&
      BigInt(c.deposit) % BigInt(c.reward) === 0n &&
      BigInt(c.available) <= BigInt(c.deposit) &&
      BigInt(c.available) / BigInt(c.reward) === BigInt(c.remainingSlots) &&
      (!c.closed || c.reason === "CAMPAIGN_ENDED") &&
      (c.reason === "CAMPAIGN_ENDED" ||
        (c.reason === "BUDGET_EXHAUSTED") === (c.remainingSlots === "0")),
  );
const order = z.object({
  orderId: hash,
  chainId: z.literal(400),
  contract: walletAddress,
  buyer: walletAddress,
  seller: walletAddress.optional(),
  referrer: walletAddress.optional(),
  item: z.string().max(120).nullable().optional(),
  pickupNote: z.string().max(160).nullable().optional(),
  reward: amount.optional(),
  publicId: referralCode.nullable().optional(),
  timestamp: amount.optional(),
  linkCommitment: hash,
  price: amount,
  status: z.enum(["paid", "holding", "cancelled", "expired", "refunded", "finalized"]),
  readyAt: amount.nullable(),
  pickup: z.object({ transaction: hash, unlockAt: amount }).nullable(),
  resolution: z.object({ transaction: hash }).nullable(),
  actions: z.array(z.object({ method: orderOperation })),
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
  operation: z.union([operationName, z.enum(["fund", "pay"])]),
  status: z.enum(["confirmed", "confirming", "reverted", "unseen", "pending"]),
});
export type Success =
  | { type: "funded"; campaign: z.infer<typeof campaign>; budget?: Budget }
  | { type: "paid"; order: z.infer<typeof order> };

export type Position = { operation: "fund" | "pay"; id: Hex };
export async function readPosition(
  app: Deployment,
  session: Session,
  position: Position,
): Promise<Success> {
  const { id, operation } = position;
  const csrf = session.csrfToken;
  if (operation === "fund") {
    const offer = campaign.parse(await request("campaigns/" + id, { csrf }));
    requireMatch(offer.campaignId === id && offer.owner === session.address);
    const budget = await readBudget(app, id, offer.deposit, csrf);
    return { type: "funded", campaign: offer, budget };
  }
  const raw = await request("orders/" + id, { csrf });
  if (!z.object({ confirmationState: z.literal("confirmed") }).safeParse(raw).success)
    throw new CheckoutIssue("ORDER_CONFIRMING");
  const details = order.parse(raw);
  requireMatch(
    details.seller &&
      details.referrer &&
      details.reward &&
      details.timestamp &&
      details.orderId === id &&
      details.contract === app.contract &&
      [details.buyer, details.seller, details.referrer].includes(session.address),
  );
  return { type: "paid", order: details };
}

export function confirmedRecord(result: Success, app: Deployment, session: Session): Attempt {
  const base = {
    wallet: session.address,
    contract: app.contract,
    deadline: "0",
    confirmed: true,
  } as const;
  return result.type === "funded"
    ? {
        ...base,
        operation: "fund",
        id: result.campaign.campaignId,
        hash: result.campaign.fundingReceipt.transaction,
        value: result.campaign.deposit,
      }
    : {
        ...base,
        operation: "pay",
        id: result.order.orderId,
        hash: result.order.payment.transaction,
        value: result.order.price,
      };
}

export async function reconcile(
  app: Deployment,
  record: Attempt,
  session: Session,
  code?: string,
  withBudget = false,
  position?: Position,
): Promise<Success | null> {
  const { id, operation, wallet } = record;
  requireMatch(app.contract === record.contract && wallet === session.address);
  const csrf = session.csrfToken;
  let verified;
  if (position)
    requireMatch(
      position.id === id && position.operation === operation && record.confirmed && record.hash,
    );
  else requireMatch(operation === (code ? "pay" : "fund"));
  if (record.action) {
    const action = record.action;
    requireMatch(
      record.confirmed &&
        record.hash &&
        (action.operation === "withdraw" ||
          (action.id === id &&
            (operation === "fund"
              ? action.operation === "close" || action.operation === "reclaimAvailable"
              : orderOperation.safeParse(action.operation).success))),
    );
  }
  const submitted = record.action ?? record;
  if (submitted.hash && (!position || record.action)) {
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
          (!record.action && !position
            ? !verified || result.fundingReceipt.transaction === verified
            : record.hash === result.fundingReceipt.transaction),
      );
      if (withBudget || record.action) {
        const budget = await readBudget(app, id, result.deposit, csrf);
        const action = record.action;
        if (action) {
          if (action.operation === "close") {
            if (!budget.closed) return null;
          } else if (action.operation === "reclaimAvailable") {
            if (BigInt(budget.reclaimed) <= BigInt(action.prior ?? "0")) return null;
          } else {
            requireMatch(action.operation === "withdraw");
            const credit = budget.credits.find((c) => c.allocationId === action.id);
            if (!credit?.withdrawal) return null;
            requireMatch(!verified || verified === credit.withdrawal.transaction);
          }
        }
        return { type: "funded", campaign: result, budget };
      }
      return { type: "funded", campaign: result };
    } catch (error) {
      if (error instanceof CheckoutIssue && error.message === "AWAITING_FUNDING") return null;
      throw error;
    }
  }
  const raw = await request("orders/" + id, { csrf });
  if (z.object({ status: z.literal("awaitingPayment") }).safeParse(raw).success) return null;
  const result = order.parse(raw);
  const payment = record.action || position ? record.hash : verified;
  requireMatch(
    result.orderId === id &&
      result.contract === app.contract &&
      result.price === record.value &&
      (position
        ? [result.buyer, result.seller, result.referrer].includes(wallet)
        : result.buyer === wallet &&
          code &&
          result.linkCommitment === keccak256(stringToHex(code))) &&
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
