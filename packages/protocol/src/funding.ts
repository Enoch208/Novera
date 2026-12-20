import { maxUint256 } from "viem";

/** Fixed amounts in the payment asset's base units. */
export interface RewardTerms {
  price: bigint;
  reward: bigint;
}

function requirePositiveUint256(value: bigint, field: string): void {
  if (typeof value !== "bigint" || value <= 0n || value > maxUint256) {
    throw new RangeError(`${field} must be a positive uint256.`);
  }
}

function validateTerms({ price, reward }: RewardTerms): void {
  requirePositiveUint256(price, "Price");
  requirePositiveUint256(reward, "Reward");
  if (reward >= price) throw new RangeError("Reward must be below the purchase price.");
}

export function calculateCampaignFunding(terms: RewardTerms, slots: bigint): bigint {
  validateTerms(terms);
  requirePositiveUint256(slots, "Slot count");
  const funding = terms.reward * slots;
  requirePositiveUint256(funding, "Funding");
  return funding;
}

/** Check the initial deposit before treating it as a number of reward slots. */
export function countFundedSlots(terms: RewardTerms, funding: bigint): bigint {
  validateTerms(terms);
  requirePositiveUint256(funding, "Funding");
  if (funding % terms.reward !== 0n) {
    throw new RangeError("Funding must cover a whole number of rewards.");
  }
  return funding / terms.reward;
}
