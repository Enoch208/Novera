import { describe, expect, it } from "vitest";
import { hashTypedData, toHex, zeroAddress } from "viem";
import {
  eligibilityMode,
  hashCampaignTerms,
  merchantPermitData,
  orderPermitData,
  permitDomain,
  policyVersion,
  walletBuyerTag,
  walletMerchantScope,
  type CampaignTerms,
} from "@novera/protocol";

const id = (n: number) => toHex(n, { size: 32 });
const owner = toHex(10, { size: 20 });
const buyer = toHex(11, { size: 20 });
const referrer = toHex(12, { size: 20 });
const contract = toHex(13, { size: 20 });
const domain = permitDomain(400, contract);
const merchantScope = walletMerchantScope(owner);
const terms: CampaignTerms = {
  campaignId: id(1),
  itemCommitment: id(2),
  owner,
  merchantScope,
  mode: eligibilityMode.wallet,
  price: 20n,
  reward: 2n,
  endsAt: 2_000_000_000n,
  pickupSeconds: 300,
  holdSeconds: 60,
  policyVersion,
};
const termsHash = hashCampaignTerms(terms);
const merchant = {
  owner,
  merchantScope,
  mode: terms.mode,
  termsHash,
  fundingAmount: 10n,
  nonce: id(3),
  deadline: 150n,
};
const order = {
  orderId: id(4),
  campaignId: terms.campaignId,
  termsHash,
  merchantScope,
  buyer,
  buyerTag: walletBuyerTag(merchantScope, buyer),
  referrer,
  linkCommitment: id(5),
  price: terms.price,
  reward: terms.reward,
  nonce: id(6),
  deadline: 170n,
};

function assertAllFieldsBound<T extends object>(data: T, hash: (input: T) => string) {
  const original = hash(data);
  for (const [key, value] of Object.entries(data)) {
    const replacement =
      typeof value === "bigint"
        ? value + 1n
        : typeof value === "number"
          ? value + 1
          : toHex(99, { size: value.length === 42 ? 20 : 32 });
    expect(hash({ ...data, [key]: replacement }), key).not.toBe(original);
  }
}

describe("settlement permits", () => {
  it("commits every campaign, funding and order field", () => {
    assertAllFieldsBound(terms, hashCampaignTerms);
    assertAllFieldsBound(merchant, (m) => hashTypedData(merchantPermitData(domain, m)));
    assertAllFieldsBound(order, (m) => hashTypedData(orderPermitData(domain, m)));
  });

  it("binds both signatures to the network and settlement deployment", () => {
    for (const other of [permitDomain(31337, contract), permitDomain(400, buyer)]) {
      expect(hashTypedData(orderPermitData(other, order))).not.toBe(
        hashTypedData(orderPermitData(domain, order)),
      );
      expect(hashTypedData(merchantPermitData(other, merchant))).not.toBe(
        hashTypedData(merchantPermitData(domain, merchant)),
      );
    }
    expect(() => permitDomain(0, contract)).toThrow();
    expect(() => permitDomain(400, zeroAddress)).toThrow();
  });

  it("scopes wallet eligibility to the merchant and buyer", () => {
    expect(walletBuyerTag(walletMerchantScope(referrer), buyer)).not.toBe(order.buyerTag);
    expect(walletBuyerTag(merchantScope, referrer)).not.toBe(order.buyerTag);
  });
});
