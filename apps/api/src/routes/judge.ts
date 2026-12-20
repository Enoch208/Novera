import { readFile } from "node:fs/promises";
import { Hono } from "hono";
import { verify } from "../../scripts/me/proof.ts";
import { hubBlockOne, hubTransport, SettlementFailure } from "../../scripts/me/network.ts";
import { limitAttempts, type Env } from "./guards.ts";

async function checkRun() {
  const manifest = JSON.parse(
    await readFile(new URL("../../scripts/me/testnet.json", import.meta.url), "utf8"),
  );
  const result = await verify(manifest, hubTransport(), hubBlockOne, false);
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
    historical: { endBlock, verifiedTransactions, receipts, availableUmec, heldUmec },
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
  app.get("/judge", limitAttempts(60), async (c) => {
    c.header("Cache-Control", "no-store");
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
      return c.json({ status: "verified", ...previous });
    } catch (error) {
      return c.json(
        {
          status: error instanceof SettlementFailure ? "mismatch" : "unavailable",
          lastVerifiedAt: previous?.observed.checkedAt ?? null,
        },
        503,
      );
    }
  });
  return app;
}
