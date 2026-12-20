import { expect, it } from "vitest";
import { campaignRates } from "@/lib/settlement/report";

it("keeps unearned sales out of rates and displays no ratio for a zero denominator", () => {
  expect(campaignRates({ kept: 0, metrics: { retainedSales: "0", rewardSpend: "0" } })).toEqual({
    perOrder: "—",
    perUnit: "—",
  });
});
it("calculates exact rewards from base units beyond JavaScript's safe integer range", () => {
  const spend = 9007199254740993n * 10000000000n;
  expect(
    campaignRates({
      kept: 3,
      metrics: { retainedSales: String(spend * 10n), rewardSpend: String(spend) },
    }),
  ).toEqual({ perOrder: "3002399751580331 umec", perUnit: "10×" });
});
it("indicates when a rate is rounded and preserves fractional test units", () => {
  expect(campaignRates({ kept: 1, metrics: { retainedSales: "20", rewardSpend: "3" } })).toEqual({
    perOrder: "0.0000000003 umec",
    perUnit: "≈ 6.67×",
  });
});
