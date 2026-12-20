import { z } from "zod";
import { getAddress, isAddress, isHash, formatUnits, isHex } from "viem";
import { metaEarthTestnetId, referralCode, type OfferDraft } from "@novera/protocol";

export const walletAddress = z
  .string()
  .refine((v) => isAddress(v))
  .transform((v) => getAddress(v));
export const hash = z.string().refine(isHash);
export const bytes = z
  .string()
  .refine((v) => isHex(v) && v.length % 2 === 0)
  .transform((v) => v as `0x${string}`);
export const amount = z.string().regex(/^(0|[1-9]\d{0,77})$/);
export const deployment = z.object({
  chainId: z.literal(metaEarthTestnetId),
  contract: walletAddress,
  mode: z.enum(["wallet", "meId"]),
});
export const config = deployment.extend({ origin: z.url() });
export type Deployment = z.infer<typeof config>;
export const fundingReceipt = z
  .object({ transaction: hash, confirmations: amount, requiredConfirmations: z.int().positive() })
  .refine((v) => BigInt(v.confirmations) >= BigInt(v.requiredConfirmations));
export const terms = deployment.extend({
  campaignId: hash,
  item: z.string().min(1).max(120),
  pickupNote: z.string().max(160).nullable(),
  remainingSlots: amount,
  termsHash: hash,
  seller: walletAddress,
  payeeCommitment: hash.optional(),
  referrer: z
    .string()
    .regex(/^0x[a-fA-F0-9]{4}…[a-fA-F0-9]{4}$/)
    .optional(),
  price: amount,
  reward: amount,
  endsAt: amount,
  pickupSeconds: z.int().positive(),
  holdSeconds: z.int().positive(),
  available: z.boolean(),
  reason: z.enum(["BUDGET_EXHAUSTED", "CAMPAIGN_ENDED"]).nullable(),
  fundingReceipt,
});
export type OfferTerms = z.infer<typeof terms>;
export const offerPhoto = (item: string) =>
  item === "Jollof & grilled chicken"
    ? {
        src: "/demo/products/jollof.webp",
        width: 700,
        height: 561,
        alt: "Jollof rice, grilled chicken and plantain",
      }
    : null;
export type Intent =
  | { kind: "fund"; draft: OfferDraft }
  | { kind: "enroll"; offer: OfferTerms }
  | { kind: "pay"; offer: OfferTerms; code: string };
export const link = z.object({ code: referralCode, campaignId: hash, referrer: walletAddress });
export const short = (value: string) => value.slice(0, 6) + "…" + value.slice(-4);
export const money = (value: string | bigint) => formatUnits(BigInt(value), 10) + " umec";
export const when = (value: string) =>
  new Date(Number(value) * 1000).toLocaleString("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }) + " UTC";
export function duration(seconds: number) {
  return seconds % 3600 === 0
    ? String(seconds / 3600) + (seconds === 3600 ? " hour" : " hours")
    : seconds % 60 === 0
      ? String(seconds / 60) + (seconds === 60 ? " minute" : " minutes")
      : String(seconds) + (seconds === 1 ? " second" : " seconds");
}
