import { maxUint256, maxUint64, parseAbi, type Hex } from "viem";
import { z } from "zod";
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

export const campaignIdInput = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/)
  .transform((value) => value.toLowerCase() as Hex);
export const referralCode = z.string().regex(/^[A-Za-z0-9_-]{32}$/);
export const quoteInput = z.strictObject({ code: referralCode, termsHash: campaignIdInput });

export type CampaignInput = z.output<typeof campaignInput>;
export type QuoteInput = z.output<typeof quoteInput>;

// Only checkout writes and the read methods used to verify the current offer.
export const checkoutAbi = parseAbi([
  "struct CampaignTerms { bytes32 campaignId; bytes32 itemCommitment; address owner; bytes32 merchantScope; uint8 mode; uint256 price; uint256 reward; uint64 endsAt; uint32 pickupSeconds; uint32 holdSeconds; uint16 policyVersion; }",
  "struct MerchantPermit { address owner; bytes32 merchantScope; uint8 mode; bytes32 termsHash; uint256 fundingAmount; bytes32 nonce; uint64 deadline; }",
  "struct OrderPermit { bytes32 orderId; bytes32 campaignId; bytes32 termsHash; bytes32 merchantScope; address buyer; bytes32 buyerTag; address referrer; bytes32 linkCommitment; uint256 price; uint256 reward; bytes32 nonce; uint64 deadline; }",
  "function createCampaign(CampaignTerms t, MerchantPermit p, bytes signature) payable",
  "function pay(OrderPermit p, bytes signature) payable",
  "function MODE() view returns (uint8)",
  "function PERMIT_SIGNER() view returns (address)",
  "function termsHashOf(bytes32 campaignId) view returns (bytes32)",
  "function closed(bytes32 campaignId) view returns (bool)",
  "function campaign(bytes32 id) view returns ((address owner, uint64 endsAt, uint32 pickupSeconds, uint32 holdSeconds) terms, (bytes32 merchantScope, uint256 price, uint256 reward, uint256 available, uint256 reserved, uint256 finalized) budget)",
  "function rewardStatus(bytes32 scope, bytes32 buyerTag) view returns (uint8)",
]);
