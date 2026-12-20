import { describe, expect, it } from "vitest";
import { maxUint256, maxUint64, toHex } from "viem";
import { campaignInput, quoteInput } from "@novera/protocol";

const campaign = {
  item: "  Fresh coffee  ",
  price: "20",
  reward: "2",
  slots: "5",
  endsAt: "2000000000",
  pickupSeconds: 300,
  holdSeconds: 60,
};

describe("checkout requests", () => {
  it("keeps large base unit amounts exact and normalizes the item name", () => {
    const price = 2n ** 128n + 1n;
    expect(campaignInput.parse({ ...campaign, price: String(price) })).toMatchObject({
      item: "Fresh coffee",
      price,
      reward: 2n,
      slots: 5n,
      endsAt: 2_000_000_000n,
    });
  });

  it.each([
    { item: " " },
    { item: "Coffee\nTea" },
    { price: 20 },
    { price: "1e6" },
    { slots: "0" },
    { reward: "20" },
    { slots: String(maxUint256) },
    { price: String(maxUint256 + 1n) },
    { endsAt: String(maxUint64 - 359n) },
    { pickupSeconds: 2 ** 32 },
    { holdSeconds: 0 },
    { holdSeconds: 1.5 },
    { owner: "override" },
    { mode: 1 },
  ])("rejects invalid or server-owned campaign fields %j", (change) => {
    expect(campaignInput.safeParse({ ...campaign, ...change }).success).toBe(false);
  });

  it("takes only a referral code and the terms the buyer saw", () => {
    const input = { code: "a-0_".repeat(8), termsHash: toHex(99, { size: 32 }) };
    expect(quoteInput.parse(input)).toEqual(input);
    for (const change of [
      { referrer: "x" },
      { price: "1" },
      { buyer: "x" },
      { code: "abc" },
      { termsHash: "0x42" },
    ]) {
      expect(quoteInput.safeParse({ ...input, ...change }).success).toBe(false);
    }
  });
});
