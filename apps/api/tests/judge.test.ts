import { it, expect, vi } from "vitest";
import { judgeRoutes } from "../src/routes/judge.ts";

it("shares live checks and never returns an old success as a new verification", async () => {
  let now = 0;
  const sample = {
    network: "testnet",
    chainId: 400,
    contract: "0x1" as const,
    mode: "wallet",
    historical: {
      basis: "archive",
      endBlock: "4",
      verifiedTransactions: 2,
      receipts: [],
      availableUmec: [],
      heldUmec: "0",
    },
    observed: { currentBlock: "5", currentBalanceEvm: "0", checkedAt: "2026-12-20T00:00:00Z" },
    verify: "",
    sandbox: [],
  };
  const read = vi.fn(() => Promise.resolve(sample));
  const api = judgeRoutes(read, () => now);
  const results = await Promise.all([api.request("/judge"), api.request("/judge")]);
  expect(results.every((r) => r.status === 200)).toBe(true);
  expect(read).toHaveBeenCalledTimes(1);
  expect((await api.request("/judge", { method: "POST" })).status).toBe(404);
  now += 31_000;
  read.mockRejectedValueOnce(new Error("private details"));
  const failed = await api.request("/judge");
  expect(failed.status).toBe(503);
  expect(await failed.json()).toEqual({
    status: "unavailable",
    lastVerifiedAt: sample.observed.checkedAt,
  });
  read.mockResolvedValueOnce({
    ...sample,
    historical: { ...sample.historical, basis: "reconstructed" },
  });
  const reconstructed = await api.request("/judge");
  expect(reconstructed.status).toBe(200);
  expect(await reconstructed.json()).toMatchObject({ status: "reconstructed" });
});
