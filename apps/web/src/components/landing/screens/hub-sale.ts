import { evmUnitsPerUmec } from "@novera/protocol";
import history from "../../../../../api/scripts/me/testnet-history.json";

const names: Record<string, string> = {
  buyerRefund: "Buyer",
  saleProceeds: "Shop",
  referralReward: "Tobi",
};
const umec = (value: string) => String(BigInt(value) / evmUnitsPerUmec);
const kept = history.receipts.find((r) => r.status === "finalized");
const settled = kept?.timeline.find((e) => e.name === "OrderResolved");

export const hubSale = {
  chainId: history.chainId,
  network: "ME Hub testnet",
  block: settled?.block,
  status: kept?.status,
  price: kept && umec(kept.price),
  reward: kept && umec(kept.reward),
  referrer: "Tobi",
  withdrawals: kept?.credits.map((c) => ({
    recipient: names[c.kind],
    units: umec(c.amount),
  })),
  remainingBudget: history.heldUmec,
};
