import { z } from "zod";
import {
  checkoutAbi,
  eligibilityMode,
  evmUnitsPerUmec,
  hashCampaignTerms,
  hubFeeReserve,
  policyVersion,
  referralPayee,
  walletBuyerTag,
  walletMerchantScope,
} from "@novera/protocol";
import {
  decodeFunctionData,
  encodeAbiParameters,
  keccak256,
  stringToHex,
  type Address,
  type Hex,
} from "viem";
import {
  amount,
  bytes,
  hash,
  link,
  short,
  walletAddress,
  type Deployment,
  type Intent,
} from "./offer";
import { CheckoutIssue, request, type Session } from "./wallet";

const transaction = z.object({
  chainId: z.literal(400),
  from: walletAddress,
  to: walletAddress,
  data: bytes,
  value: amount,
});
const simulation = z.object({
  status: z.literal("simulated"),
  transaction,
  gasPrice: amount,
  gasEstimate: amount,
  timestamp: amount,
  gasLimit: amount,
  feeReserveEvm: amount,
  requiredBalanceEvm: amount,
});
export const simulated = simulation.extend({ deadline: amount });
export const actionPreview = simulation.extend({ deadline: z.null() });
export function checkSimulation(
  preview: z.infer<typeof simulation>,
  app: Deployment,
  owner: Address,
) {
  const gas = BigInt(preview.gasLimit);
  const price = BigInt(preview.gasPrice);
  const fee = hubFeeReserve(gas, price);
  requireMatch(
    preview.transaction.to === app.contract &&
      preview.transaction.from === owner &&
      gas > 0n &&
      price > 0n &&
      gas >= BigInt(preview.gasEstimate) &&
      BigInt(preview.feeReserveEvm) === fee &&
      BigInt(preview.requiredBalanceEvm) === BigInt(preview.transaction.value) + fee,
  );
}
export type Payment = Exclude<Intent, { kind: "enroll" }>;
export type Review = { id: Hex; preview: z.infer<typeof simulated>; endsAt: string };
export function requireMatch(test: unknown): asserts test {
  if (!test) throw new CheckoutIssue("SETTLEMENT_MISMATCH");
}
const digest = (input: string) => keccak256(stringToHex(input));
function note(item: string, pickup: string) {
  return keccak256(
    encodeAbiParameters(
      [{ type: "string" }, { type: "string" }],
      [item.trim().normalize(), pickup.trim().normalize()],
    ),
  );
}
export function inspectPayment(
  intent: Payment,
  app: Deployment,
  owner: Address,
  id: Hex,
  raw: unknown,
): Review {
  const preview = simulated.parse(raw);
  checkSimulation(preview, app, owner);
  const { transaction: tx } = preview;
  const call = decodeFunctionData({ abi: checkoutAbi, data: tx.data });
  const now = BigInt(preview.timestamp);
  const deadline = BigInt(preview.deadline);
  const value = BigInt(tx.value);
  requireMatch(deadline > now && deadline <= now + 120n);
  if (intent.kind === "fund") {
    requireMatch(call.functionName === "createCampaign");
    const [terms, p] = call.args;
    const draft = intent.draft;
    const duration = BigInt(draft.hours) * 3600n;
    requireMatch(
      terms.owner === owner &&
        terms.campaignId === id &&
        terms.policyVersion === policyVersion &&
        draft.mode === app.mode &&
        terms.mode === eligibilityMode[app.mode] &&
        p.mode === terms.mode &&
        p.owner === owner &&
        terms.itemCommitment === note(draft.item, draft.pickup) &&
        terms.pickupSeconds === draft.pickupMinutes * 60 &&
        terms.holdSeconds === draft.holdSeconds &&
        terms.endsAt <= now + duration &&
        terms.endsAt + 120n > now + duration &&
        p.deadline === deadline &&
        deadline <= terms.endsAt &&
        terms.price === BigInt(draft.price) * evmUnitsPerUmec &&
        terms.reward === BigInt(draft.reward) * evmUnitsPerUmec &&
        p.termsHash === hashCampaignTerms(terms) &&
        terms.merchantScope === p.merchantScope &&
        (app.mode === "meId" || terms.merchantScope === walletMerchantScope(owner)) &&
        p.fundingAmount === value &&
        value === BigInt(draft.deposit) * evmUnitsPerUmec &&
        value === terms.reward * BigInt(draft.slots),
    );
    return { id, preview, endsAt: String(terms.endsAt) };
  }
  requireMatch(call.functionName === "pay");
  const [p] = call.args;
  const { offer, code } = intent;
  requireMatch(
    offer.contract === app.contract &&
      offer.mode === app.mode &&
      offer.available &&
      p.orderId === id &&
      p.buyer === owner &&
      p.campaignId === offer.campaignId &&
      p.termsHash === offer.termsHash &&
      p.linkCommitment === digest(code) &&
      short(p.referrer) === offer.referrer &&
      referralPayee(code, p.referrer) === offer.payeeCommitment &&
      p.deadline === deadline &&
      deadline <= BigInt(offer.endsAt) &&
      p.price === value &&
      tx.value === offer.price &&
      String(p.reward) === offer.reward &&
      (app.mode === "meId" ||
        (p.merchantScope === walletMerchantScope(offer.seller) &&
          p.buyerTag === walletBuyerTag(p.merchantScope, owner))),
  );
  return { id, preview, endsAt: offer.endsAt };
}

export async function preflight(intent: Payment, app: Deployment, session: Session, id: Hex) {
  const preview = await request("transactions/preflight/" + intent.kind + "/" + id, {
    csrf: session.csrfToken,
    consent: app.mode === "meId",
  });
  return inspectPayment(intent, app, session.address, id, preview);
}

export async function prepare(intent: Payment, app: Deployment, session: Session, key: string) {
  const data = await request(intent.kind === "fund" ? "campaigns/prepare" : "orders/quote", {
    key,
    csrf: session.csrfToken,
    consent: app.mode === "meId",
    body:
      intent.kind === "fund"
        ? intent.draft
        : { code: intent.code, termsHash: intent.offer.termsHash },
  });
  const id =
    intent.kind === "fund"
      ? z.object({ terms: z.object({ campaignId: hash }) }).parse(data).terms.campaignId
      : z.object({ permit: z.object({ orderId: hash }) }).parse(data).permit.orderId;
  const result = await preflight(intent, app, session, id);
  requireMatch(
    z.object({ transaction }).parse(data).transaction.data === result.preview.transaction.data,
  );
  return result;
}

export async function enroll(
  offer: Extract<Intent, { kind: "enroll" }>["offer"],
  app: Deployment,
  session: Session,
  key: string,
) {
  const result = link.parse(
    await request("campaigns/" + offer.campaignId + "/links", {
      key,
      csrf: session.csrfToken,
      consent: app.mode === "meId",
      body: {},
    }),
  );
  requireMatch(result.campaignId === offer.campaignId && result.referrer === session.address);
  return app.origin + "/r/" + result.code;
}
