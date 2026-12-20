import { it, expect } from "vitest";
import { toHex } from "viem";
import { pilotInput } from "../src/ledger/pilot.ts";

function input(record: Record<string, unknown>) {
  return pilotInput.safeParse({
    campaignIds: [toHex(1n, { size: 32 })],
    participants: [
      {
        date: "2026-12-20",
        role: "vendor",
        group: "independent",
        device: "desktop",
        assisted: false,
        consentToQuote: true,
        ...record,
      },
    ],
  });
}
it("accepts observed merchant economics with optional gross margin", () => {
  const economics = { maximumRewardUmec: "2", wouldRepeat: true, reason: "Short pickup time" };
  expect(input({ economics }).success).toBe(true);
  expect(input({ economics: { ...economics, grossMarginUmec: "1.01" } }).success).toBe(false);
});
it.each([
  "did:example:123",
  "0x" + "a".repeat(40),
  "me1" + "b".repeat(38),
  "https://private.example",
  "person@example.com",
  "line\nbreak",
])("rejects identifying or multi-line notes (%#)", (approvedQuote) => {
  expect(input({ approvedQuote }).success).toBe(false);
});
it("does not accept participant names or manual settlement totals", () => {
  expect(input({ name: "Someone" }).success).toBe(false);
  expect(input({ paid: 10, finalized: 9 }).success).toBe(false);
});
