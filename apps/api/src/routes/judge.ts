import {
  matchHistory,
  recordedHistory,
  replayTransaction,
  replayPath,
  testnetExplorer,
} from "../../scripts/me/history.ts";
import { Hono } from "hono";
import { verify, recordedProof } from "../../scripts/me/proof.ts";
import { hubBlockOne, hubTransport, SettlementFailure } from "../../scripts/me/network.ts";
import { limitAttempts, type Env } from "./guards.ts";

async function checkRun() {
  const manifest = recordedProof();
  const result = await verify(manifest, hubTransport(), hubBlockOne, false);
  matchHistory(manifest, result);
  const {
    chainId,
    contract,
    endBlock,
    verifiedTransactions,
    receipts,
    availableUmec,
    heldUmec,
    currentBlock,
    currentBalanceEvm,
  } = result;
  return {
    network: "Meta Earth Hub testnet",
    chainId,
    contract,
    mode: "wallet",
    historical: {
      basis: result.historicalState,
      endBlock,
      verifiedTransactions,
      receipts,
      availableUmec,
      heldUmec,
    },
    observed: { currentBlock, currentBalanceEvm, checkedAt: new Date().toISOString() },
    verify: "pnpm verify:me",
    sandbox: ["pnpm install --frozen-lockfile", "pnpm check:checkout", "pnpm check:me-funding"],
  };
}

// A single public verification can require dozens of RPC reads. Coalesce
// concurrent requests and never reuse a previous success after a failed refresh.
export function judgeRoutes(read = checkRun, now = Date.now) {
  const app = new Hono<Env>();
  let inflight: ReturnType<typeof read> | undefined;
  let previous: Awaited<ReturnType<typeof read>> | undefined;
  let refreshAt = 0;
  app.get("/judge/replay", limitAttempts(120), (c) => {
    c.header("Cache-Control", "public, max-age=300");
    c.header("X-Content-Type-Options", "nosniff");
    try {
      return c.json(recordedHistory());
    } catch {
      c.header("Cache-Control", "no-store");
      return c.json({ status: "unavailable" }, 503);
    }
  });
  app.get("/judge/replay/:hash", limitAttempts(120), (c) => {
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Cache-Control", "no-store");
    const hash = c.req.param("hash");
    if (!/^0x[0-9a-f]{64}$/i.test(hash)) return c.json({ error: "UNKNOWN_TRANSACTION" }, 404);
    try {
      const record = replayTransaction(recordedHistory(), hash);
      if (!record) return c.json({ error: "UNKNOWN_TRANSACTION" }, 404);
      c.header("Cache-Control", "public, max-age=300");
      return c.json(record);
    } catch {
      return c.json({ status: "unavailable" }, 503);
    }
  });
  app.get("/judge", limitAttempts(60), async (c) => {
    c.header("Cache-Control", "no-store");
    c.header(
      "Link",
      '</judge/replay>; rel="alternate"; type="application/json"; title="Historical testnet replay"',
    );
    try {
      if (now() >= refreshAt || !previous) {
        inflight ??= read()
          .then((value) => {
            previous = value;
            refreshAt = now() + 30_000;
            return value;
          })
          .finally(() => {
            inflight = undefined;
          });
        await inflight;
      }
      if (!previous) throw Error("Evidence unavailable");
      return c.json({
        status: previous.historical.basis === "archive" ? "verified" : "reconstructed",
        replay: "/judge/replay",
        explorer: testnetExplorer,
        transactions: recordedHistory().transactions.map(({ step, hash }) => ({
          step,
          hash,
          replay: replayPath(hash),
        })),
        ...previous,
      });
    } catch (error) {
      return c.json(
        {
          status:
            error instanceof SettlementFailure ||
            (error instanceof Error && error.message === "LEDGER_MISMATCH")
              ? "mismatch"
              : "unavailable",
          lastVerifiedAt: previous?.observed.checkedAt ?? null,
        },
        503,
      );
    }
  });
  return app;
}
