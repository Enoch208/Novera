import { z } from "zod";
import { referralCode, type Receipt } from "@novera/protocol";
import type { Hex } from "viem";
import { merchantMetrics } from "./account.ts";
import type { Snapshot } from "./sync.ts";

const id = z.string().regex(/^0x[0-9a-f]{64}$/);
const note = z
  .string()
  .min(1)
  .max(500)
  .regex(/^(?!.*(?:0x[0-9a-f]{16}|me1[a-z0-9]{25}|did:|@|https?:|\d{8}|\p{Cc}))[\s\S]+$/iu);
const amount = z.string().regex(/^(0|[1-9]\d{0,77})$/);
const attempt = z.strictObject({
  orderId: id.optional(),
  sharedProofId: referralCode.optional(),
  failureReason: note.optional(),
  changeMade: note.optional(),
  retestOutcome: note.optional(),
  pickupSeconds: z.int().nonnegative().optional(),
});
export const pilotInput = z.strictObject({
  invited: z
    .strictObject({ team: z.int().nonnegative(), independent: z.int().nonnegative() })
    .optional(),
  campaignIds: z.array(id).min(1).max(50),
  participants: z
    .array(
      z.strictObject({
        date: z.iso.date(),
        role: z.enum(["vendor", "referrer", "buyer"]),
        group: z.enum(["team", "independent"]),
        device: z.enum(["ios", "android", "desktop", "other"]),
        assisted: z.boolean(),
        consentToQuote: z.boolean(),
        approvedQuote: note.optional(),
        opened: z.boolean().nullable().optional(),
        attempts: z.array(attempt).max(100).optional(),
        economics: z
          .strictObject({
            maximumRewardUmec: amount,
            grossMarginUmec: amount.optional(),
            wouldRepeat: z.boolean(),
            reason: note,
          })
          .optional(),
      }),
    )
    .min(1)
    .max(500),
});
export type PilotInput = z.infer<typeof pilotInput>;
type Ledger = Pick<
  Snapshot,
  "chainId" | "height" | "contract" | "timestamp" | "receipts" | "campaigns"
>;
export function pilotReport(
  input: PilotInput,
  ledger: Ledger,
  internalOrders: readonly Hex[],
  shared: (id: string, order: Receipt) => boolean,
) {
  const ids = new Set(input.campaignIds);
  const campaigns = ledger.campaigns.filter((c) => ids.has(c.campaignId));
  if (
    ids.size !== input.campaignIds.length ||
    campaigns.length !== ids.size ||
    new Set(campaigns.map((c) => c.owner)).size !== 1
  )
    throw Error("Select confirmed campaigns from one merchant.");
  const sales = new Map(
    ledger.receipts.filter((r) => ids.has(r.campaignId)).map((r) => [r.orderId, r]),
  );
  const seen = new Set<string>();
  const groups = (["team", "independent"] as const).map((group) => {
    const people = input.participants.filter((person) => person.group === group);
    const invited = input.invited?.[group] ?? null;
    if (invited !== null && invited < people.length)
      throw Error("The invitation count is below confirmed participation.");
    const buyers = people.filter((person) => person.role === "buyer");
    const confirmed: Receipt[] = [];
    const observations = people.map((person) => {
      const { attempts, approvedQuote, economics, opened, ...profile } = person;
      if (approvedQuote && !person.consentToQuote) throw Error("Missing quotation consent.");
      if (
        (person.role !== "vendor" && economics) ||
        (person.role !== "buyer" && (attempts || opened !== undefined))
      )
        throw Error("Observation does not match the participant role.");
      const results = (attempts ?? []).map(({ orderId, sharedProofId, ...observation }) => {
        if (!orderId) {
          if (!observation.failureReason || sharedProofId)
            throw Error("Unpaid attempts need a reason and cannot include proof.");
          return { ...observation, status: "noConfirmedPayment" as const };
        }
        const order = sales.get(orderId as Hex);
        if (!order || seen.has(orderId)) throw Error("Duplicate or unconfirmed order.");
        if (group === "independent" && internalOrders.includes(order.orderId))
          throw Error("Internal rehearsal orders cannot count toward independent results.");
        seen.add(orderId);
        confirmed.push(order);
        if (sharedProofId && (!order.resolution || !shared(sharedProofId, order)))
          throw Error("The public receipt is unavailable or does not match.");
        return {
          ...observation,
          status: order.status,
          ...(sharedProofId ? { proof: "/proof/" + sharedProofId } : {}),
        };
      });
      return { ...profile, approvedQuote, economics, opened, attempts: results };
    });
    const attempts = observations.reduce((total, p) => total + p.attempts.length, 0);
    const measured = buyers.filter((b) => typeof b.opened === "boolean");
    return {
      group,
      invited,
      participants: people.length,
      buyers: buyers.length,
      opened: measured.length ? measured.filter((b) => b.opened).length : null,
      opensMeasured: measured.length,
      attempts,
      noConfirmedPayment: attempts - confirmed.length,
      confirmed: merchantMetrics(confirmed),
      observations,
    };
  });
  return {
    version: 1,
    network: "Meta Earth Hub testnet",
    chainId: ledger.chainId,
    contract: ledger.contract,
    salesUnit: "EVM base units",
    throughBlock: String(ledger.height),
    throughUtc: new Date(Number(ledger.timestamp) * 1000).toISOString(),
    source:
      "Participant observations and groups are self-reported. Payments and withdrawals are checked against confirmed testnet events.",
    groups,
  };
}
