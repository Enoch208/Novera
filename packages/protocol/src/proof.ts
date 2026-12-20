import { type Address, isAddress, isHash, isAddressEqual, maxUint256 } from "viem";
import { z } from "zod";
import type { orderReceipt } from "./receipt.ts";
import { metaEarthTestnetId } from "./chains.ts";

export type Receipt = NonNullable<ReturnType<typeof orderReceipt>>;
const verificationSteps =
  "Check each transaction receipt on chain 400. Match the contract, event name, log index and amounts. A credit is paid out only when its Withdrawal event is present.";
const mask = (value: Address) => value.slice(0, 6) + "…" + value.slice(-4);

// Private order history also includes paid orders before a final outcome.
export function settlementTimeline(receipt: Receipt, times: ReadonlyMap<bigint, bigint>) {
  const { payment, pickup, resolution, credits } = receipt;
  function event(name: string, ref: Pick<typeof payment, "block" | "transaction" | "logIndex">) {
    const timestamp = times.get(BigInt(ref.block));
    if (timestamp === undefined) throw Error("Missing block time");
    return {
      name,
      block: ref.block,
      transaction: ref.transaction,
      logIndex: ref.logIndex,
      timestamp: String(timestamp),
    };
  }
  return [
    event("OrderPaid", payment),
    ...(pickup ? [event("PickupConfirmed", pickup)] : []),
    ...(resolution ? [event("OrderResolved", resolution)] : []),
    ...credits.flatMap((credit) => [
      event("CreditIssued", credit.issued),
      ...(credit.withdrawn ? [event("Withdrawal", credit.withdrawn)] : []),
    ]),
  ].sort((a, b) =>
    a.block === b.block ? a.logIndex - b.logIndex : BigInt(a.block) < BigInt(b.block) ? -1 : 1,
  );
}

// Explicit allowlist. A public block reference can be followed to a public
// transaction, but private checkout data is never included in the response.
export function publicReceiptV1(
  receipt: Receipt,
  times: ReadonlyMap<bigint, bigint>,
  mode: "wallet" | "meId" = "wallet",
) {
  const { payment, pickup, resolution, credits } = receipt;
  if (!resolution || receipt.chainId !== metaEarthTestnetId) throw Error("Incomplete settlement");
  const timeline = settlementTimeline(receipt, times);
  return {
    version: 1,
    chainId: receipt.chainId,
    contract: receipt.contract,
    mode,
    asset: "MEC",
    decimals: 18,
    seller: mask(receipt.seller),
    referrer: mask(receipt.referrer),
    status: receipt.status,
    price: receipt.price,
    reward: receipt.reward,
    pickupBy: payment.pickupBy,
    unlockAt: pickup?.unlockAt ?? null,
    credits: credits.map((credit) => ({
      kind: credit.kind,
      amount: credit.amount,
      issued: credit.issued.transaction,
      withdrawn: credit.withdrawn?.transaction ?? null,
    })),
    timeline,
    verification: verificationSteps,
  };
}

const amount = z.string().refine((n) => /^[1-9]\d{0,77}$/.test(n) && BigInt(n) <= maxUint256);
const time = z.string().regex(/^(0|[1-9]\d{0,19})$/);
const hash = z.string().refine(isHash);
const masked = z.string().regex(/^0x[\da-fA-F]{4}…[\da-fA-F]{4}$/);
const publicRecord = z.strictObject({
  version: z.literal(1),
  chainId: z.literal(metaEarthTestnetId),
  contract: z.string().refine((v) => isAddress(v)),
  mode: z.enum(["wallet", "meId"]),
  asset: z.literal("MEC"),
  decimals: z.literal(18),
  seller: masked,
  referrer: masked,
  status: z.enum(["cancelled", "expired", "refunded", "finalized"]),
  price: amount,
  reward: amount,
  pickupBy: time,
  unlockAt: time.nullable(),
  credits: z
    .array(
      z.strictObject({
        kind: z.enum(["buyerRefund", "saleProceeds", "referralReward"]),
        amount,
        issued: hash,
        withdrawn: hash.nullable(),
      }),
    )
    .min(1)
    .max(2),
  timeline: z
    .array(
      z.strictObject({
        name: z.enum([
          "OrderPaid",
          "PickupConfirmed",
          "OrderResolved",
          "CreditIssued",
          "Withdrawal",
        ]),
        block: time,
        transaction: hash,
        logIndex: z.int().nonnegative(),
        timestamp: time,
      }),
    )
    .min(3)
    .max(7),
  verification: z.literal(verificationSteps),
  confirmedThrough: time.optional(),
  requiredConfirmations: z.int().positive().optional(),
});

export type PublicReceiptV1 = z.output<typeof publicRecord>;

// Validate a redacted response without a wallet. Only a chain read can
// establish that its event references are canonical.
export function readPublicReceiptV1(value: unknown, contract: Address): PublicReceiptV1 {
  function requireValid(ok: unknown): asserts ok {
    if (!ok) throw Error("INVALID_PUBLIC_RECEIPT");
  }
  const parsed = publicRecord.safeParse(value);
  requireValid(parsed.success);
  const receipt = parsed.data;
  const { credits, timeline, status, unlockAt, confirmedThrough, requiredConfirmations } = receipt;
  requireValid(
    isAddressEqual(receipt.contract, contract) &&
      (confirmedThrough === undefined) === (requiredConfirmations === undefined),
  );
  const seen = new Map<string, string>();
  for (const [i, event] of timeline.entries()) {
    const prior = timeline[i - 1];
    if (prior) {
      requireValid(
        prior.block === event.block
          ? prior.logIndex < event.logIndex && prior.timestamp === event.timestamp
          : BigInt(prior.block) < BigInt(event.block) &&
              BigInt(prior.timestamp) <= BigInt(event.timestamp),
      );
    }
    requireValid(!seen.has(event.transaction) || seen.get(event.transaction) === event.block);
    seen.set(event.transaction, event.block);
    if (confirmedThrough !== undefined)
      requireValid(BigInt(event.block) <= BigInt(confirmedThrough));
  }
  const picked = status === "finalized" || status === "refunded";
  const kept = status === "finalized";
  const expected = kept ? ["saleProceeds", "referralReward"] : ["buyerRefund"];
  const payment = timeline[0];
  const start = picked ? 2 : 1;
  const resolved = timeline[start + expected.length];
  requireValid(
    payment?.name === "OrderPaid" &&
      BigInt(payment.timestamp) < BigInt(receipt.pickupBy) &&
      resolved?.name === "OrderResolved" &&
      credits.length === expected.length,
  );
  if (picked) {
    const pickup = timeline[1];
    requireValid(
      pickup?.name === "PickupConfirmed" &&
        unlockAt !== null &&
        BigInt(pickup.timestamp) < BigInt(receipt.pickupBy) &&
        BigInt(pickup.timestamp) < BigInt(unlockAt) &&
        BigInt(resolved.timestamp) >= BigInt(unlockAt) === kept,
    );
  } else {
    requireValid(
      unlockAt === null &&
        BigInt(resolved.timestamp) >= BigInt(receipt.pickupBy) === (status === "expired"),
    );
  }
  const remaining = timeline.slice(start + expected.length + 1);
  for (const [i, credit] of credits.entries()) {
    const issue = timeline[start + i];
    requireValid(
      credit.kind === expected[i] &&
        credit.amount === (i === 0 ? receipt.price : receipt.reward) &&
        issue?.name === "CreditIssued" &&
        issue.transaction === resolved.transaction &&
        credit.issued === resolved.transaction,
    );
    if (credit.withdrawn) {
      const index = remaining.findIndex(
        (event) => event.name === "Withdrawal" && event.transaction === credit.withdrawn,
      );
      requireValid(index !== -1);
      remaining.splice(index, 1);
    }
  }
  requireValid(remaining.length === 0);
  return receipt;
}
