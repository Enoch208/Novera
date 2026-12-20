import {
  encodeAbiParameters,
  getAddress,
  hashStruct,
  keccak256,
  zeroAddress,
  type Address,
  type Hex,
  type TypedDataDefinition,
} from "viem";

export const eligibilityMode = { wallet: 0, meId: 1 } as const;
export const policyVersion = 1;

export function permitDomain(chainId: number, verifyingContract: Address) {
  if (!Number.isSafeInteger(chainId) || chainId < 1 || verifyingContract === zeroAddress) {
    throw new RangeError("Expected a chain ID and settlement contract address.");
  }
  return {
    name: "Novera",
    version: "1",
    chainId,
    verifyingContract: getAddress(verifyingContract),
  } as const;
}

const termsTypes = {
  CampaignTerms: [
    { name: "campaignId", type: "bytes32" },
    { name: "itemCommitment", type: "bytes32" },
    { name: "owner", type: "address" },
    { name: "merchantScope", type: "bytes32" },
    { name: "mode", type: "uint8" },
    { name: "price", type: "uint256" },
    { name: "reward", type: "uint256" },
    { name: "endsAt", type: "uint64" },
    { name: "pickupSeconds", type: "uint32" },
    { name: "holdSeconds", type: "uint32" },
    { name: "policyVersion", type: "uint16" },
  ],
} as const;

const merchantTypes = {
  MerchantPermit: [
    { name: "owner", type: "address" },
    { name: "merchantScope", type: "bytes32" },
    { name: "mode", type: "uint8" },
    { name: "termsHash", type: "bytes32" },
    { name: "fundingAmount", type: "uint256" },
    { name: "nonce", type: "bytes32" },
    { name: "deadline", type: "uint64" },
  ],
} as const;

const orderTypes = {
  OrderPermit: [
    { name: "orderId", type: "bytes32" },
    { name: "campaignId", type: "bytes32" },
    { name: "termsHash", type: "bytes32" },
    { name: "merchantScope", type: "bytes32" },
    { name: "buyer", type: "address" },
    { name: "buyerTag", type: "bytes32" },
    { name: "referrer", type: "address" },
    { name: "linkCommitment", type: "bytes32" },
    { name: "price", type: "uint256" },
    { name: "reward", type: "uint256" },
    { name: "nonce", type: "bytes32" },
    { name: "deadline", type: "uint64" },
  ],
} as const;

type Domain = ReturnType<typeof permitDomain>;
export type CampaignTerms = TypedDataDefinition<typeof termsTypes>["message"];
export type MerchantPermit = TypedDataDefinition<typeof merchantTypes>["message"];
export type OrderPermit = TypedDataDefinition<typeof orderTypes>["message"];

export function hashCampaignTerms(terms: CampaignTerms) {
  return hashStruct({ types: termsTypes, primaryType: "CampaignTerms", data: terms });
}

export function merchantPermitData(domain: Domain, message: MerchantPermit) {
  return { domain, types: merchantTypes, primaryType: "MerchantPermit", message } as const;
}

export function orderPermitData(domain: Domain, message: OrderPermit) {
  return { domain, types: orderTypes, primaryType: "OrderPermit", message } as const;
}

// Wallet-only deployments derive both values again from the actual callers.
export function walletMerchantScope(owner: Address) {
  return keccak256(encodeAbiParameters([{ type: "address" }], [owner]));
}

export function walletBuyerTag(scope: Hex, buyer: Address) {
  return keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "address" }], [scope, buyer]));
}
