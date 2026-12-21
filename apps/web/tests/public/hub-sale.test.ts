import { describe, expect, it } from "vitest";
import manifest from "../../../api/scripts/me/testnet.json";
import { hubSale } from "@/components/landing/screens/hub-sale";

describe("landing settlement", () => {
  it("shows the recorded Hub sale from the verified manifest", () => {
    const finalized = manifest.transactions.find((t) => t.step === "finalize");
    expect(hubSale).toEqual({
      chainId: manifest.chainId,
      network: "ME Hub testnet",
      block: finalized?.block,
      status: "finalized",
      price: manifest.expected.price,
      reward: manifest.expected.reward,
      referrer: "Tobi",
      withdrawals: [
        { recipient: "Shop", units: manifest.expected.withdrawals[1] },
        { recipient: "Tobi", units: manifest.expected.withdrawals[2] },
      ],
      remainingBudget: manifest.expected.balance,
    });
  });
});
