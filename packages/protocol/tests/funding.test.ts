import { describe, expect, it } from "vitest";
import {
  calculateCampaignFunding,
  countFundedSlots,
  formatTokenAmount,
  parseTokenAmount,
} from "@novera/protocol";

describe("fixed referral rewards", () => {
  const terms = { price: 20n, reward: 2n };
  const max = (1n << 256n) - 1n;

  it("funds only the rewards for the requested number of purchases", () => {
    const offer = { price: parseTokenAmount("20", 6), reward: parseTokenAmount("2.01", 6) };
    const funding = calculateCampaignFunding(offer, 5n);
    expect(formatTokenAmount(funding, 6)).toBe("10.05");
    expect(countFundedSlots(offer, funding)).toBe(5n);
  });

  it.each([
    { price: 0n, reward: 1n },
    { price: 20n, reward: 0n },
    { price: 20n, reward: -1n },
    { price: 20n, reward: 20n },
    { price: 20n, reward: 21n },
    { price: max + 1n, reward: 1n },
  ])("rejects price $price and reward $reward", (invalid) => {
    expect(() => calculateCampaignFunding(invalid, 1n)).toThrow(RangeError);
    expect(() => countFundedSlots(invalid, 20n)).toThrow(RangeError);
  });

  it.each([0n, -1n, 1n, 11n, max + 1n])("rejects an invalid deposit of %s", (funding) => {
    expect(() => countFundedSlots(terms, funding)).toThrow(RangeError);
  });

  it.each([0n, -1n, max / 2n + 1n])("rejects an invalid slot count of %s", (slots) => {
    expect(() => calculateCampaignFunding(terms, slots)).toThrow(RangeError);
  });

  it("keeps the full uint256 range exact", () => {
    const offer = { price: max, reward: 1n };
    expect(calculateCampaignFunding(offer, max)).toBe(max);
    expect(countFundedSlots(offer, max)).toBe(max);
  });
});
