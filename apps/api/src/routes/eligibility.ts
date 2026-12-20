import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import type { createWalletAuth } from "../auth/sessions.ts";
import { hubLookup, type Lookup } from "../identity/hub.ts";
import { cookie, limitAttempts, type Env } from "./guards.ts";

export function eligibilityRoutes(
  origin: string,
  auth: ReturnType<typeof createWalletAuth>,
  lookup: Lookup = hubLookup(),
  mode: "wallet" | "meId" = "wallet",
) {
  const app = new Hono<Env>();
  app.get("/api/me/eligibility", limitAttempts(12), async (c) => {
    c.header("Cache-Control", "private, no-store");
    const session = auth.authorize(getCookie(c, cookie), c.req.header("X-CSRF-Token"));
    if (!session.ok)
      return c.json(
        { error: session.status === 401 ? "SIGN_IN_REQUIRED" : "INVALID_CSRF" },
        session.status,
      );
    if (c.req.header("Origin") !== origin || c.req.header("X-ME-ID-Consent") !== "lookup")
      return c.json({ error: "CONSENT_REQUIRED" }, 403);
    if (new URL(c.req.url).search) return c.json({ error: "INVALID_REQUEST" }, 400);
    const status = await lookup(session.address).catch(() => "unavailable" as const);
    return c.json(
      {
        status,
        mode,
        network: "testnet",
        layer: "hub",
        checkedAt: new Date().toISOString(),
      },
      status === "unavailable" || status === "malformed" ? 503 : 200,
    );
  });
  return app;
}
