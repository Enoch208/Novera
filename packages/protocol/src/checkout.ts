import {
  keccak256,
  encodeAbiParameters,
  type Address,
  maxUint256,
  maxUint64,
  parseAbi,
  type Hex,
} from "viem";
import { z } from "zod";
import { evmUnitsPerUmec } from "./chains.ts";
import { calculateCampaignFunding } from "./funding.ts";

const amount = z
  .string()
  .regex(/^[1-9]\d{0,77}$/)
  .transform(BigInt)
  .refine((n) => n <= maxUint256);
const duration = z.int().positive().max(0xffff_ffff);

export const campaignInput = z
  .strictObject({
    item: z
      .string()
      .trim()
      .normalize()
      .min(1)
      .max(120)
      .refine((value) => !/\p{Cc}/u.test(value)),
    pickupNote: z
      .string()
      .trim()
      .normalize()
      .min(1)
      .max(160)
      .refine((value) => !/\p{Cc}/u.test(value))
      .optional(),
    price: amount,
    reward: amount,
    slots: amount,
    endsAt: amount,
    pickupSeconds: duration,
    holdSeconds: duration,
  })
  .transform((draft, ctx) => {
    if (draft.endsAt + BigInt(draft.pickupSeconds + draft.holdSeconds) > maxUint64) {
      ctx.addIssue({ code: "custom", message: "Order deadlines exceed uint64." });
      return z.NEVER;
    }
    try {
      return { ...draft, fundingAmount: calculateCampaignFunding(draft, draft.slots) };
    } catch {
      ctx.addIssue({ code: "custom", message: "Invalid price, reward or funding amount." });
      return z.NEVER;
    }
  });

// Match the merchant draft export. The quoted deposit is a cross-check only.
const draftNumber = z.int().positive().max(1_000_000);
function merchantDraft<M extends "wallet" | "meId">(mode: M) {
  return z
    .strictObject({
      status: z.literal("draft"),
      mode: z.literal(mode),
      item: z.string(),
      pickup: z.string(),
      price: draftNumber,
      reward: draftNumber,
      slots: draftNumber,
      hours: draftNumber,
      pickupMinutes: draftNumber,
      holdSeconds: draftNumber,
      deposit: z.int().positive(),
    })
    .refine((d) => BigInt(d.deposit) === BigInt(d.reward) * BigInt(d.slots));
}
export const offerDraft = merchantDraft("wallet");
export const identityOfferDraft = merchantDraft("meId");
export type OfferDraft = z.output<typeof offerDraft | typeof identityOfferDraft>;

export function freezeDraft(draft: OfferDraft, timestamp: bigint) {
  return campaignInput.parse({
    item: draft.item,
    pickupNote: draft.pickup,
    price: String(BigInt(draft.price) * evmUnitsPerUmec),
    reward: String(BigInt(draft.reward) * evmUnitsPerUmec),
    slots: String(draft.slots),
    endsAt: String(timestamp + BigInt(draft.hours) * 3600n),
    pickupSeconds: draft.pickupMinutes * 60,
    holdSeconds: draft.holdSeconds,
  });
}

export const campaignIdInput = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/)
  .transform((value) => value.toLowerCase() as Hex);
export const transactionOperation = z.enum([
  "fund",
  "pay",
  "confirmPickup",
  "cancel",
  "expirePickup",
  "finalize",
  "refund",
  "close",
  "reclaimAvailable",
  "withdraw",
]);
export type SettlementAction = Exclude<z.output<typeof transactionOperation>, "fund" | "pay">;
export const transactionInput = z.strictObject({
  operation: transactionOperation,
  id: campaignIdInput,
  hash: campaignIdInput,
});
export type TransactionInput = z.output<typeof transactionInput>;
export const referralCode = z.string().regex(/^[A-Za-z0-9_-]{32}$/);
// Bind the complete payee without exposing an address or a stable identifier across links.
export function referralPayee(code: string, referrer: Address) {
  return keccak256(
    encodeAbiParameters(
      [{ type: "string" }, { type: "address" }],
      [referralCode.parse(code), referrer],
    ),
  );
}
export const quoteInput = z.strictObject({ code: referralCode, termsHash: campaignIdInput });

export type CampaignInput = z.output<typeof campaignInput>;
export type QuoteInput = z.output<typeof quoteInput>;

// Checkout calls and the read methods used to verify settlement.
export const checkoutAbi = parseAbi([
  "struct CampaignTerms { bytes32 campaignId; bytes32 itemCommitment; address owner; bytes32 merchantScope; uint8 mode; uint256 price; uint256 reward; uint64 endsAt; uint32 pickupSeconds; uint32 holdSeconds; uint16 policyVersion; }",
  "struct MerchantPermit { address owner; bytes32 merchantScope; uint8 mode; bytes32 termsHash; uint256 fundingAmount; bytes32 nonce; uint64 deadline; }",
  "struct OrderPermit { bytes32 orderId; bytes32 campaignId; bytes32 termsHash; bytes32 merchantScope; address buyer; bytes32 buyerTag; address referrer; bytes32 linkCommitment; uint256 price; uint256 reward; bytes32 nonce; uint64 deadline; }",
  "function createCampaign(CampaignTerms t, MerchantPermit p, bytes signature) payable",
  "function pay(OrderPermit p, bytes signature) payable",
  "function order(bytes32 id) view returns ((address buyer,uint64 pickupBy,uint8 status,address referrer,uint64 unlockAt) purchase,bytes32 campaignId)",
  "function confirmPickup(bytes32 orderId)",
  "function cancel(bytes32 orderId)",
  "function expirePickup(bytes32 orderId)",
  "function refund(bytes32 orderId)",
  "function finalize(bytes32 orderId)",
  "function credits(bytes32 allocationId) view returns (address payee,uint8 kind,uint256 amount)",
  "function withdraw(bytes32 allocationId)",
  "function close(bytes32 campaignId)",
  "function reclaimAvailable(bytes32 campaignId)",
  "function reclaimed(bytes32 campaignId) view returns (uint256)",
  "function MODE() view returns (uint8)",
  "function PERMIT_SIGNER() view returns (address)",
  "function termsHashOf(bytes32 campaignId) view returns (bytes32)",
  "function closed(bytes32 campaignId) view returns (bool)",
  "function campaign(bytes32 id) view returns ((address owner, uint64 endsAt, uint32 pickupSeconds, uint32 holdSeconds) terms, (bytes32 merchantScope, uint256 price, uint256 reward, uint256 available, uint256 reserved, uint256 finalized) budget)",
  "function rewardStatus(bytes32 scope, bytes32 buyerTag) view returns (uint8)",
]);
