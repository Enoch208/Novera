import { Hono } from "hono";
import { z } from "zod";
import {
  comparisonStatement,
  comparisonResult,
  walletChallengeInput,
  walletProofInput,
} from "@novera/protocol";
import { createWalletChallenges, AuthCapacityError } from "../auth/wallet.ts";
import { hubResolver, type ResolveIdentity } from "../identity/hub.ts";
import { limitAttempts, requireJsonOrigin, requestLimit, type Env } from "./guards.ts";

const pair = z.uuidv4();
const challenge = z.strictObject({ pair, wallet: walletChallengeInput });
const comparison = z.strictObject({
  pair,
  first: walletProofInput,
  second: walletProofInput,
  consent: z.literal(true),
});

// Independent nonce store. Comparison never authenticates a session or authorizes a permit.
export function comparisonRoutes(origin: string, resolve: ResolveIdentity = hubResolver()) {
  const app = new Hono<Env>().basePath("/api/identity");
  const proofs = createWalletChallenges(origin);
  app.use("*", requireJsonOrigin(origin), requestLimit, async (c, next) => {
    if (c.req.header("X-ME-ID-Consent") !== "lookup" || new URL(c.req.url).search)
      return c.json({ error: "CONSENT_REQUIRED" }, 403);
    await next();
  });
  app.onError((err, c) =>
    err instanceof AuthCapacityError
      ? c.json({ error: "RATE_LIMITED" }, 429)
      : c.json({ error: "INVALID_COMPARISON" }, 400),
  );
  app.post("/challenge", limitAttempts(24), async (c) => {
    const input = challenge.parse(await c.req.json());
    return c.json(proofs.issue(origin, input.wallet, comparisonStatement(input.pair)));
  });
  app.post("/compare", limitAttempts(12), async (c) => {
    const input = comparison.parse(await c.req.json());
    if (input.first.address === input.second.address)
      return c.json({ error: "DISTINCT_WALLETS_REQUIRED" }, 400);
    const signed = await Promise.all(
      [input.first, input.second].map((p) =>
        proofs.verify(origin, p, comparisonStatement(input.pair)),
      ),
    );
    if (!signed.every(Boolean)) return c.json({ error: "PROOF_EXPIRED" }, 400);
    const [a, b] = await Promise.all(
      [input.first, input.second].map((p) =>
        resolve(p.address).catch(() => ({ status: "unavailable" as const })),
      ),
    );
    if (!a || !b) return c.json({ error: "LOOKUP_FAILED" }, 503);
    const relation =
      a.status === "linked" && b.status === "linked"
        ? a.did === b.did
          ? "same"
          : "different"
        : "unverified";
    return c.json(
      comparisonResult.parse({
        first: a.status,
        second: b.status,
        relation,
        checkedAt: new Date().toISOString(),
      }),
    );
  });
  return app;
}
