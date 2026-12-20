import { getAddress, isAddress, isHex, zeroAddress, type Hex } from "viem";
import { z } from "zod";
import { metaEarthTestnetId } from "./chains.ts";

export const walletChallengeInput = z.strictObject({
  address: z
    .string()
    .refine((value) => value.length === 42 && isAddress(value) && value !== zeroAddress)
    .transform((value) => getAddress(value)),
  chainId: z.literal(metaEarthTestnetId),
});

// The server retrieves the message by nonce. The client only supplies proof.
export const walletProofInput = walletChallengeInput.extend({
  nonce: z.string().regex(/^[0-9a-f]{48}$/),
  signature: z.custom<Hex>(
    (value) => typeof value === "string" && value.length === 132 && isHex(value),
    "Expected a 65-byte wallet signature.",
  ),
});

export type WalletChallengeInput = z.input<typeof walletChallengeInput>;
export type WalletAccount = z.output<typeof walletChallengeInput>;
export type WalletProofInput = z.input<typeof walletProofInput>;
