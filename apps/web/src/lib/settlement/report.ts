import { money } from "./offer";

// Each offer pays a fixed reward. Keep the amounts in EVM units through division.
export function campaignRates({
  kept,
  metrics,
}: {
  kept: number;
  metrics: { retainedSales: string; rewardSpend: string };
}) {
  const reward = BigInt(metrics.rewardSpend);
  const retained = BigInt(metrics.retainedSales);
  const perOrder = kept ? money(reward / BigInt(kept)) : "—";
  if (!reward) return { perOrder, perUnit: "—" };
  const scaled = retained * 100n;
  const rounded = (scaled + reward / 2n) / reward;
  const fraction = String(rounded % 100n)
    .padStart(2, "0")
    .replace(/0+$/, "");
  const decimal = String(rounded / 100n) + (fraction ? "." + fraction : "");
  const perUnit =
    rounded === 0n && retained > 0n
      ? "<0.01×"
      : (scaled % reward === 0n ? "" : "≈ ") + decimal + "×";
  return { perOrder, perUnit };
}
