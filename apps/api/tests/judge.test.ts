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

it("serves only historical, redacted evidence when the provider is unreachable", async () => {
  const read = vi.fn(() => Promise.reject(new Error("RPC unavailable")));
  const api = judgeRoutes(read);
  const replay = await api.request("/judge/replay");
  expect(replay.status).toBe(200);
  expect(read).not.toHaveBeenCalled();
  const raw = await replay.text();
  const parsed = JSON.parse(raw) as {
    receipts: { status: string }[];
    transactions: { timestampUtc: string }[];
  };
  expect(parsed).toMatchObject({
    version: 1,
    status: "historical",
    chainId: 400,
    mode: "wallet",
    heldUmec: "18",
  });
  expect(parsed.receipts.map((r) => r.status)).toEqual(["refunded", "finalized"]);
  expect(parsed.transactions).toHaveLength(14);
  const times = parsed.transactions.map((t) => Date.parse(t.timestampUtc));
  expect(times.every(Number.isFinite)).toBe(true);
  expect(times).toEqual([...times].sort((a, b) => a - b));
  const { recordedProof } = await import("../scripts/me/proof.ts");
  const p = recordedProof();
  for (const privateValue of [
    p.signer,
    p.owner,
    p.first,
    p.second,
    p.buyer,
    ...p.orders,
    "buyerTag",
    "currentBalanceEvm",
    "observed",
    "signature",
  ])
    expect(raw).not.toContain(privateValue);
  const failed = await api.request("/judge");
  expect(failed.status).toBe(503);
  expect(failed.headers.get("Link")).toContain("</judge/replay>");
  expect(await failed.json()).toEqual({ status: "unavailable", lastVerifiedAt: null });
  expect((await api.request("/judge/replay", { method: "POST" })).status).toBe(404);
});

it("checks the archived event order, amounts, actors and private fields before replay", async () => {
  const { readHistory, recordedHistory } = await import("../scripts/me/history.ts");
  const replay = recordedHistory();
  const [refund, sale] = replay.receipts;
  if (!refund || !sale) throw Error("Missing history");
  expect(readHistory(replay)).toEqual(replay);
  for (const value of [
    { ...replay, session: "private" },
    { ...replay, receipts: [{ ...refund, did: "private" }, sale] },
    { ...replay, transactions: replay.transactions.map((t) => ({ ...t, address: "private" })) },
    { ...replay, receipts: [{ ...refund, referrer: sale.referrer }, sale] },
    { ...replay, receipts: [{ ...refund, reward: "1" }, sale] },
    {
      ...replay,
      receipts: [
        {
          ...refund,
          timeline: refund.timeline.map((e) => ({
            ...e,
            timestamp: String(BigInt(e.timestamp) + 1n),
          })),
        },
        sale,
      ],
    },
    { ...replay, transactions: replay.transactions.slice().reverse() },
    { ...replay, verified: true },
  ])
    expect(() => readHistory(value)).toThrow();
});

it("links the pinned transactions to redacted historical events even during an outage", async () => {
  const { recordedHistory, replayPath } = await import("../scripts/me/history.ts");
  const history = recordedHistory();
  const read = vi.fn(() => Promise.reject(new Error("offline")));
  const app = judgeRoutes(read);
  for (const tx of history.transactions) {
    const path = replayPath(tx.hash);
    const response = await app.request(path);
    expect(response.status).toBe(200);
    const record = (await response.json()) as { events: unknown[]; payouts: unknown[] };
    expect(record).toMatchObject({
      status: "historical",
      transaction: tx,
      chainId: 400,
      mode: "wallet",
    });
    const events = history.receipts.flatMap((r) =>
      r.timeline.filter((e) => e.transaction === tx.hash),
    );
    expect(record.events).toEqual(events.map(({ name, logIndex }) => ({ name, logIndex })));
    if (tx.step === "finalize") {
      expect(record.payouts).toEqual([
        { event: "CreditIssued", kind: "saleProceeds", amountEvm: "200000000000" },
        { event: "CreditIssued", kind: "referralReward", amountEvm: "20000000000" },
      ]);
    }
    if (tx.step === "refundWithdrawal")
      expect(record.payouts).toEqual([
        { event: "Withdrawal", kind: "buyerRefund", amountEvm: "200000000000" },
      ]);
    expect((await app.request(path, { method: "POST" })).status).toBe(404);
    expect(JSON.stringify(record)).not.toMatch(
      /buyerTag|orderId|nonce|signature|currentBalance|checkedAt/,
    );
  }
  for (const bad of ["0x123", "0x" + "0".repeat(64)]) {
    expect((await app.request(replayPath(bad))).status).toBe(404);
  }
  expect(read).not.toHaveBeenCalled();
});

it("keeps stale heads and incomplete reads separate from mismatches", async () => {
  const { verificationFailure, SettlementFailure } = await import("../scripts/me/network.ts");
  const failures = [
    [new SettlementFailure("STALE_RPC"), 2],
    [new SettlementFailure("AWAITING_CONFIRMATIONS"), 2],
    [new SettlementFailure("REORG"), 2],
    [new Error("sensitive provider information"), 2],
    [new SettlementFailure("WRONG_RECIPIENT"), 1],
    [new Error("INVALID_PUBLIC_RECEIPT"), 1],
    [new Error("LEDGER_MISMATCH"), 1],
  ] as const;
  for (const [failure, exitCode] of failures) {
    const result = verificationFailure(failure);
    expect(result.exitCode).toBe(exitCode);
    expect(result.code).not.toContain("sensitive");
    const api = judgeRoutes(() => Promise.reject(failure));
    const response = await api.request("/judge");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      status: exitCode === 2 ? "unavailable" : "mismatch",
      lastVerifiedAt: null,
    });
  }
});
