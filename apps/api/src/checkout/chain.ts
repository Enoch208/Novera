import {
  checkoutAbi,
  eligibilityMode,
  metaEarthTestnetId,
  walletBuyerTag,
  walletMerchantScope,
} from "@novera/protocol";
import {
  createPublicClient,
  isAddressEqual,
  isHash,
  keccak256,
  zeroHash,
  type Address,
  type Hex,
  type Transport,
} from "viem";
import { CheckoutError, type Offer } from "./store.ts";

export type Snapshot = {
  timestamp: bigint;
  blockNumber: bigint;
  blockHash?: `0x${string}`;
  campaign?: {
    owner: Address;
    merchantScope: `0x${string}`;
    price: bigint;
    reward: bigint;
    available: bigint;
    reserved?: bigint;
    finalized?: bigint;
    reclaimed?: bigint;
    endsAt: bigint;
    pickupSeconds: number;
    holdSeconds: number;
    closed: boolean;
    termsHash: `0x${string}`;
    rewardStatus: number;
  };
};

export type ReadSnapshot = (
  offer?: Offer,
  buyer?: Address,
  identity?: { scope: Hex; buyerTag: Hex },
) => Promise<Snapshot>;

export function settlementReader(
  transport: Transport,
  address: Address,
  signer: Address,
  expectedMode: 0 | 1 = eligibilityMode.wallet,
  pin?: { checkpoint: Hex; codeHash: Hex },
): ReadSnapshot {
  const client = createPublicClient({ transport, cacheTime: 0 });
  return async (offer, buyer, identity) => {
    const [chainId, head, anchor] = await Promise.all([
      client.getChainId(),
      client.getBlock(),
      pin && client.getBlock({ blockNumber: 1n }),
    ]);
    const now = BigInt(Math.floor(Date.now() / 1000));
    if (
      chainId !== metaEarthTestnetId ||
      (pin && anchor?.hash !== pin.checkpoint) ||
      !isHash(head.hash) ||
      head.timestamp < now - 120n ||
      head.timestamp > now + 30n
    ) {
      throw new CheckoutError(503, "CHAIN_UNAVAILABLE");
    }

    // Read all fields at one height, then check that its hash is still canonical.
    const blockNumber = head.number;
    const at = { address, abi: checkoutAbi, blockNumber };
    async function readCampaign() {
      if (!offer) return undefined;
      const args = [offer.campaignId] as const;
      if (buyer && (expectedMode === eligibilityMode.meId) !== !!identity)
        throw new CheckoutError(503, "SETTLEMENT_MISMATCH");
      const scope = identity?.scope ?? walletMerchantScope(offer.owner);
      return Promise.all([
        client.readContract({ ...at, functionName: "termsHashOf", args }),
        client.readContract({ ...at, functionName: "closed", args }),
        client.readContract({ ...at, functionName: "campaign", args }),
        client.readContract({ ...at, functionName: "reclaimed", args }),
        buyer
          ? client.readContract({
              ...at,
              functionName: "rewardStatus",
              args: [scope, identity?.buyerTag ?? walletBuyerTag(scope, buyer)],
            })
          : 0,
      ]);
    }
    // Independent reads at the same height can share one HTTP round trip.
    const [mode, authority, code, fields] = await Promise.all([
      client.readContract({ ...at, functionName: "MODE" }),
      client.readContract({ ...at, functionName: "PERMIT_SIGNER" }),
      pin && client.getCode({ address, blockNumber }),
      readCampaign(),
    ]);
    if (
      (pin && (!code || keccak256(code) !== pin.codeHash)) ||
      mode !== expectedMode ||
      !isAddressEqual(authority, signer)
    ) {
      throw new CheckoutError(503, "SETTLEMENT_MISMATCH");
    }

    const snapshot: Snapshot = { blockNumber, blockHash: head.hash, timestamp: head.timestamp };
    if (fields) {
      const [termsHash, closed, [terms, budget], reclaimed, rewardStatus] = fields;
      if (termsHash === zeroHash) throw new CheckoutError(409, "AWAITING_FUNDING");
      snapshot.campaign = { ...terms, ...budget, reclaimed, closed, termsHash, rewardStatus };
    }
    if ((await client.getBlock({ blockNumber })).hash !== head.hash) {
      throw new CheckoutError(503, "CHAIN_UNAVAILABLE");
    }
    return snapshot;
  };
}
