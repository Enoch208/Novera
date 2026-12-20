import {
  campaignInput,
  checkoutAbi,
  referralPayee,
  merchantPermitData,
  orderPermitData,
  permitDomain,
  walletBuyerTag,
  walletMerchantScope,
} from "@novera/protocol";
import { decodeFunctionData, toHex, verifyTypedData, zeroHash } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, expect, it } from "vitest";
import { createCheckout } from "../src/checkout/service.ts";
import type { Snapshot } from "../src/checkout/chain.ts";

const webOrigin = "https://shop.example";
const wallet = () => privateKeyToAccount(generatePrivateKey());
const signer = wallet();
const address = wallet().address;
const domain = permitDomain(400, address);
const owner = wallet().address;
const buyer = wallet().address;
const referrer = wallet().address;
const input = campaignInput.parse({
  item: "Coffee",
  price: "20",
  reward: "2",
  slots: "5",
  endsAt: "2000",
  pickupSeconds: 300,
  holdSeconds: 60,
});

const opened: ReturnType<typeof createCheckout>[] = [];
afterEach(() => {
  for (const api of opened.splice(0)) api.close();
});

async function fixture(draft = input) {
  const snapshot: Snapshot = { timestamp: 1_000n, blockNumber: 120n };
  const api = createCheckout({
    address,
    signer,
    webOrigin,
    read: () => Promise.resolve(snapshot),
    path: ":memory:",
  });
  opened.push(api);
  const result = await api.prepare(owner, "campaign", draft);
  const { campaignId, merchantScope } = result.terms;
  const { termsHash } = result.permit;
  const campaign = (snapshot.campaign = {
    owner,
    merchantScope,
    price: input.price,
    reward: input.reward,
    available: input.fundingAmount,
    endsAt: input.endsAt,
    pickupSeconds: input.pickupSeconds,
    holdSeconds: input.holdSeconds,
    closed: false,
    termsHash,
    rewardStatus: 0,
  });
  const link = await api.enroll(referrer, "enroll", campaignId);
  return { api, result, campaign, snapshot, link, quote: { code: link.code, termsHash } };
}

it("signs the exact campaign and funding transaction for the owner", async () => {
  const { api, result } = await fixture();
  expect(result.transaction).toMatchObject({ from: owner, to: address, chainId: 400, value: "10" });
  const decoded = decodeFunctionData({ abi: checkoutAbi, data: result.transaction.data });
  if (decoded.functionName !== "createCampaign") throw Error("Wrong call");
  const [terms, permit, signature] = decoded.args;
  expect(terms).toMatchObject({
    owner,
    merchantScope: walletMerchantScope(owner),
    price: 20n,
    reward: 2n,
  });
  expect(permit).toMatchObject({ owner, fundingAmount: 10n, deadline: 1120n });
  expect(
    await verifyTypedData({
      ...merchantPermitData(domain, permit),
      address: signer.address,
      signature,
    }),
  ).toBe(true);
  expect(await api.prepare(owner, "campaign", input)).toEqual(result);
  await expect(api.prepare(owner, "expired", { ...input, endsAt: 1000n })).rejects.toThrow(
    "CAMPAIGN_ENDED",
  );
});

it("shows the public offer without exposing a complete referrer address or permit", async () => {
  const { api, link, campaign } = await fixture();
  const preview = await api.resolve(link.code);
  expect(preview).toMatchObject({
    mode: "wallet",
    available: true,
    item: "Coffee",
    reward: "2",
    price: "20",
  });
  expect(preview.payeeCommitment).toBe(referralPayee(link.code, referrer));
  expect(preview.payeeCommitment).not.toBe(referralPayee("x".repeat(32), referrer));
  expect(JSON.stringify(preview)).not.toContain(referrer);
  expect(preview).not.toHaveProperty("signature");
  expect(link.url).toBe(webOrigin + "/r/" + link.code);
  expect(await api.enroll(referrer, "enroll2", link.campaignId)).toEqual(link);
  campaign.available = 0n;
  expect(await api.resolve(link.code)).toMatchObject({
    available: false,
    reason: "BUDGET_EXHAUSTED",
  });
});

it("binds payment to the session, stored payee and source terms, with expiry capped at campaign end", async () => {
  const { api, snapshot, quote } = await fixture();
  snapshot.timestamp = 1999n;
  const result = await api.quote(buyer, "quote", quote);
  expect(result.transaction).toMatchObject({ from: buyer, to: address, chainId: 400, value: "20" });
  const decoded = decodeFunctionData({ abi: checkoutAbi, data: result.transaction.data });
  if (decoded.functionName !== "pay") throw Error("Wrong call");
  const [permit, signature] = decoded.args;
  expect(permit).toMatchObject({
    buyer,
    referrer,
    termsHash: quote.termsHash,
    price: 20n,
    reward: 2n,
    deadline: 2000n,
    buyerTag: walletBuyerTag(walletMerchantScope(owner), buyer),
  });
  expect(
    await verifyTypedData({
      ...orderPermitData(domain, permit),
      address: signer.address,
      signature,
    }),
  ).toBe(true);
  expect(await api.quote(buyer, "quote", quote)).toEqual(result);
});

it("blocks self-referrals and mismatched checkout terms", async () => {
  const { api, link, quote, campaign } = await fixture();
  await expect(api.enroll(owner, "self", link.campaignId)).rejects.toThrow("SELF_REFERRAL");
  for (const wallet of [owner, referrer]) {
    await expect(api.quote(wallet, "self", quote)).rejects.toThrow("SELF_REFERRAL");
  }
  await expect(api.quote(buyer, "stale", { ...quote, termsHash: zeroHash })).rejects.toThrow(
    "TERMS_CHANGED",
  );
  campaign.price = 19n;
  await expect(api.quote(buyer, "bad", quote)).rejects.toThrow("SETTLEMENT_MISMATCH");
});

it.each([
  [{ rewardStatus: 1, available: 0n }, "REWARD_PENDING"],
  [{ rewardStatus: 3, available: 0n }, "REWARD_ALREADY_EARNED"],
  [{ rewardStatus: 1 }, "REWARD_PENDING"],
  [{ rewardStatus: 3 }, "REWARD_ALREADY_EARNED"],
  [{ rewardStatus: 99 }, "CHAIN_UNAVAILABLE"],
  [{ available: 1n }, "BUDGET_EXHAUSTED"],
  [{ closed: true }, "CAMPAIGN_ENDED"],
  [{ termsHash: toHex(9, { size: 32 }) }, "SETTLEMENT_MISMATCH"],
] as const)("refuses unavailable or inconsistent offers (%#)", async (change, code) => {
  const { api, campaign, quote } = await fixture();
  Object.assign(campaign, change);
  await expect(api.quote(buyer, "quote", quote)).rejects.toThrow(code);
});

it("commits pickup instructions and resolves the number of whole rewards", async () => {
  const main = await fixture({ ...input, pickupNote: "Main gate" });
  const side = await fixture({ ...input, pickupNote: "Side gate" });
  expect(main.result.terms.itemCommitment).not.toEqual(side.result.terms.itemCommitment);
  main.campaign.available = 5n;
  expect(await main.api.resolve(main.link.code)).toMatchObject({
    pickupNote: "Main gate",
    remainingSlots: "2",
  });
  await expect(
    main.api.prepare(owner, "campaign", { ...input, pickupNote: "Side gate" }),
  ).rejects.toThrow("KEY_CONFLICT");
});
