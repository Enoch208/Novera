import { afterEach, expect, it, vi } from "vitest";
import { replayData } from "@/lib/settlement/replay";
import { sharedProof, verifyRun } from "@/lib/settlement/reader";
import raw from "../../api/scripts/me/testnet-history.json";
import manifest from "../../api/scripts/me/testnet.json";

const { record, replay } = replayData(raw, manifest);
const id = "t".repeat(32);
const good = {
  network: record.network,
  chainId: record.chainId,
  mode: record.mode,
  contract: record.contract,
  status: "verified",
  observed: {
    currentBlock: record.endBlock,
    currentBalanceEvm: "0",
    checkedAt: new Date().toISOString(),
  },
  historical: {
    basis: "archive",
    verifiedTransactions: 14,
    endBlock: record.endBlock,
    receipts: record.receipts,
    heldUmec: "18",
    availableUmec: ["10", "8"],
  },
  transactions: record.transactions,
};
afterEach(() => {
  vi.unstubAllGlobals();
});
it("replays the two real offers, leaving blocked steps without new ledger entries", () => {
  expect(record).toEqual(raw);
  const frames = replay.frames;
  expect(frames.map((f) => f.available)).toEqual([
    ["8", "10"],
    ["8", "10"],
    ["10", "10"],
    ["10", "8"],
    ["10", "8"],
    ["10", "8"],
  ]);
  expect(frames.map((f) => f.held)).toEqual(["40", "40", "40", "40", "40", "18"]);
  expect(frames.filter((f) => f.blocked).map((f) => f.at)).toEqual([frames[0]?.at, frames[3]?.at]);
  for (const secret of [
    manifest.buyer,
    manifest.owner,
    manifest.first,
    manifest.second,
    ...manifest.orders,
  ]) {
    expect(JSON.stringify({ record, replay })).not.toContain(secret);
  }
  expect(() => replayData({ ...raw, privateData: true }, manifest)).toThrow();
  expect(() => replayData({ ...raw, heldUmec: "17" }, manifest)).toThrow();
  expect(() =>
    replayData({ ...raw, transactions: raw.transactions.slice().reverse() }, manifest),
  ).toThrow();
});
it("separates archive state, reconstruction and fresh balances", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json(good))
      .mockResolvedValueOnce(
        Response.json({
          ...good,
          status: "reconstructed",
          historical: { ...good.historical, basis: "reconstructed" },
        }),
      ),
  );
  expect(await verifyRun(record)).toEqual({ status: "verified", observed: good.observed });
  expect((await verifyRun(record)).status).toBe("reconstructed");
});
it.each([
  { chainId: 1 },
  { mode: "meId" },
  { contract: manifest.owner },
  { transactions: [] },
  { historical: { ...good.historical, receipts: [] } },
  { historical: { ...good.historical, basis: "reconstructed" } },
])("denies an inconsistent result %#", async (change) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ...good, ...change })));
  expect(await verifyRun(record)).toEqual({ status: "mismatch" });
});
it("drops a previous success after timeout, stale reads or an upstream mismatch", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json(good))
      .mockRejectedValueOnce(new Error("private details"))
      .mockResolvedValueOnce(
        Response.json({
          ...good,
          observed: { ...good.observed, checkedAt: "2001-01-01T00:00:00.000Z" },
        }),
      )
      .mockResolvedValueOnce(Response.json({ status: "mismatch" }, { status: 503 })),
  );
  for (const status of ["verified", "unavailable", "unavailable", "mismatch"])
    expect((await verifyRun(record)).status).toBe(status);
});
it("reads only confirmed opt-in receipts and refuses private fields or a different contract", async () => {
  const receipt = {
    ...record.receipts[0],
    confirmedThrough: record.endBlock,
    requiredConfirmations: 2,
  };
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json(receipt))
    .mockResolvedValueOnce(Response.json(receipt))
    .mockResolvedValueOnce(Response.json({ ...receipt, buyer: "private" }))
    .mockResolvedValueOnce(Response.json(record.receipts[0]))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetcher);
  expect(await sharedProof("../invalid", record.contract)).toEqual({ status: "missing" });
  expect(fetcher).not.toHaveBeenCalled();
  expect(await sharedProof(id, record.contract)).toEqual({ status: "ok", receipt });
  expect(fetcher).toHaveBeenCalledWith(
    expect.any(URL),
    expect.objectContaining({ cache: "no-store", credentials: "omit", redirect: "error" }),
  );
  expect((await sharedProof(id, manifest.owner)).status).toBe("invalid");
  for (const status of ["invalid", "invalid", "missing", "unavailable"])
    expect(await sharedProof(id, record.contract)).toEqual({ status });
});
