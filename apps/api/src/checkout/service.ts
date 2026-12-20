import { randomBytes } from "node:crypto";
import {
  checkoutAbi,
  eligibilityMode,
  hashCampaignTerms,
  merchantPermitData,
  metaEarthTestnetId,
  orderPermitData,
  permitDomain,
  policyVersion,
  walletBuyerTag,
  walletMerchantScope,
  type CampaignInput,
  type CampaignTerms,
  type QuoteInput,
} from "@novera/protocol";
import { encodeFunctionData, keccak256, stringToHex, toHex, type Address, type Hex } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import type { ReadSnapshot } from "./chain.ts";
import { CheckoutError, openCheckoutStore, type Offer } from "./store.ts";

const id = () => toHex(randomBytes(32));
const commitment = (value: string) => keccak256(stringToHex(value));
const deadline = (timestamp: bigint, endsAt: bigint) =>
  timestamp + 120n < endsAt ? timestamp + 120n : endsAt;

type Options = {
  address: Address;
  signer: Pick<PrivateKeyAccount, "signTypedData">;
  read: ReadSnapshot;
  path: string;
  webOrigin: string;
};

export function createCheckout({ address, signer, read, path, webOrigin }: Options) {
  const chainId = metaEarthTestnetId;
  const domain = permitDomain(chainId, address);
  const store = openCheckoutStore(path, chainId, address);
  const transaction = (from: Address, value: bigint, data: Hex) => ({
    chainId,
    from,
    to: address,
    value,
    data,
  });

  function prepare(owner: Address, key: string, input: CampaignInput) {
    return store.once({ wallet: owner, key, operation: "prepare", input }, async () => {
      const { timestamp } = await read();
      const { item, price, reward, fundingAmount, endsAt, pickupSeconds, holdSeconds } = input;
      if (endsAt <= timestamp) throw new CheckoutError(409, "CAMPAIGN_ENDED");
      const campaignId = id();
      const merchantScope = walletMerchantScope(owner);
      const mode = eligibilityMode.wallet;
      const terms: CampaignTerms = {
        campaignId,
        owner,
        merchantScope,
        mode,
        price,
        reward,
        endsAt,
        pickupSeconds,
        holdSeconds,
        itemCommitment: commitment(item),
        policyVersion,
      };
      const termsHash = hashCampaignTerms(terms);
      const permit = {
        owner,
        merchantScope,
        mode,
        termsHash,
        fundingAmount,
        nonce: id(),
        deadline: deadline(timestamp, endsAt),
      };
      const signature = await signer.signTypedData(merchantPermitData(domain, permit));
      const data = encodeFunctionData({
        abi: checkoutAbi,
        functionName: "createCampaign",
        args: [terms, permit, signature],
      });
      return () => {
        store.saveCampaign({ campaignId, owner, item, termsHash }, permit.nonce);
        return { terms, permit, signature, transaction: transaction(owner, fundingAmount, data) };
      };
    });
  }

  async function inspect(offer: Offer, buyer?: Address) {
    const { timestamp, blockNumber, campaign } = await read(offer, buyer);
    if (!campaign) throw new CheckoutError(503, "CHAIN_UNAVAILABLE");
    const { owner, endsAt, price, reward, pickupSeconds, holdSeconds, merchantScope } = campaign;
    const expected = hashCampaignTerms({
      campaignId: offer.campaignId,
      itemCommitment: commitment(offer.item),
      owner,
      merchantScope,
      mode: eligibilityMode.wallet,
      price,
      reward,
      endsAt,
      pickupSeconds,
      holdSeconds,
      policyVersion,
    });
    if (
      owner !== offer.owner ||
      merchantScope !== walletMerchantScope(owner) ||
      campaign.termsHash !== offer.termsHash ||
      expected !== offer.termsHash
    ) {
      throw new CheckoutError(503, "SETTLEMENT_MISMATCH");
    }
    const unavailable =
      campaign.closed || endsAt <= timestamp
        ? "CAMPAIGN_ENDED"
        : campaign.available < reward
          ? "BUDGET_EXHAUSTED"
          : null;
    return { timestamp, blockNumber, campaign, unavailable };
  }

  function enroll(referrer: Address, key: string, campaignId: Hex) {
    return store.once(
      { wallet: referrer, key, operation: "enroll", input: campaignId },
      async () => {
        const offer = store.campaign(campaignId);
        if (offer.owner === referrer) throw new CheckoutError(403, "SELF_REFERRAL");
        const { unavailable } = await inspect(offer);
        if (unavailable) throw new CheckoutError(409, unavailable);
        return () => {
          const link = store.enroll({
            campaignId,
            referrer,
            code: randomBytes(24).toString("base64url"),
          });
          return { ...link, url: webOrigin + "/r/" + link.code };
        };
      },
    );
  }

  async function resolve(code: string) {
    const { campaignId, referrer } = store.referral(code);
    const offer = store.campaign(campaignId);
    const { blockNumber, campaign, unavailable } = await inspect(offer);
    return {
      chainId,
      contract: address,
      mode: "wallet",
      campaignId,
      item: offer.item,
      termsHash: offer.termsHash,
      seller: offer.owner,
      referrer: referrer.slice(0, 6) + "…" + referrer.slice(-4),
      price: String(campaign.price),
      reward: String(campaign.reward),
      endsAt: String(campaign.endsAt),
      pickupSeconds: campaign.pickupSeconds,
      holdSeconds: campaign.holdSeconds,
      blockNumber: String(blockNumber),
      available: !unavailable,
      reason: unavailable,
    };
  }

  function quote(buyer: Address, key: string, input: QuoteInput) {
    return store.once({ wallet: buyer, key, operation: "quote", input }, async () => {
      const { code, termsHash } = input;
      const { campaignId, referrer } = store.referral(code);
      const offer = store.campaign(campaignId);
      if (offer.termsHash !== termsHash) throw new CheckoutError(409, "TERMS_CHANGED");
      if (buyer === offer.owner || buyer === referrer || offer.owner === referrer) {
        throw new CheckoutError(403, "SELF_REFERRAL");
      }
      const { timestamp, campaign, unavailable } = await inspect(offer, buyer);
      if (unavailable) throw new CheckoutError(409, unavailable);
      const { merchantScope, price, reward, endsAt, rewardStatus } = campaign;
      if (rewardStatus === 1) throw new CheckoutError(409, "REWARD_PENDING");
      if (rewardStatus === 3) throw new CheckoutError(409, "REWARD_ALREADY_EARNED");
      if (rewardStatus !== 0) throw new CheckoutError(503, "CHAIN_UNAVAILABLE");

      // An offer can change after this read. Only a successful payment reserves a reward.
      const permit = {
        orderId: id(),
        campaignId,
        termsHash,
        merchantScope,
        buyer,
        buyerTag: walletBuyerTag(merchantScope, buyer),
        referrer,
        linkCommitment: commitment(code),
        price,
        reward,
        nonce: id(),
        deadline: deadline(timestamp, endsAt),
      };
      const signature = await signer.signTypedData(orderPermitData(domain, permit));
      const data = encodeFunctionData({
        abi: checkoutAbi,
        functionName: "pay",
        args: [permit, signature],
      });
      return () => {
        store.saveQuote(permit.orderId, code, buyer, permit.nonce);
        return { permit, signature, transaction: transaction(buyer, price, data) };
      };
    });
  }

  return { prepare, enroll, resolve, quote, close: store.close };
}
