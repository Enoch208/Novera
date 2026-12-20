import { campaignIdInput, campaignInput, quoteInput, referralCode } from "@novera/protocol";
import { Hono, type MiddlewareHandler } from "hono";
import type { Address } from "viem";
import { z } from "zod";
import type { createWalletAuth } from "../auth/sessions.ts";
import type { createCheckout } from "../checkout/service.ts";
import { CheckoutError } from "../checkout/store.ts";
import { cookie, limitAttempts, requestLimit, requireJsonOrigin, type Env } from "./guards.ts";
import { getCookie } from "hono/cookie";

type Checkout = ReturnType<typeof createCheckout>;
type CheckoutEnv = Env & { Variables: { wallet: Address; key: string; checkout: Checkout } };
const requestKey = z.string().regex(/^[\w-]{8,128}$/);

export function createCheckoutRoutes(
  webOrigin: string,
  auth: ReturnType<typeof createWalletAuth>,
  checkout?: Checkout,
) {
  const app = new Hono<CheckoutEnv>();
  const authorize: MiddlewareHandler<CheckoutEnv> = async (c, next) => {
    const session = auth.authorize(getCookie(c, cookie), c.req.header("X-CSRF-Token"));
    if (!session.ok) {
      return c.json(
        { error: session.status === 401 ? "SIGN_IN_REQUIRED" : "INVALID_CSRF" },
        session.status,
      );
    }
    const key = requestKey.safeParse(c.req.header("Idempotency-Key"));
    if (!key.success) return c.json({ error: "INVALID_IDEMPOTENCY_KEY" }, 400);
    if (!checkout) return c.json({ error: "CHECKOUT_UNAVAILABLE" }, 503);
    c.set("wallet", session.address);
    c.set("key", key.data);
    c.set("checkout", checkout);
    await next();
  };
  const writes = [
    requireJsonOrigin(webOrigin),
    requestLimit,
    limitAttempts(90),
    authorize,
  ] as const;
  app.onError((error, c) => {
    if (error instanceof CheckoutError) return c.json({ error: error.message }, error.status);
    if (error instanceof z.ZodError || error instanceof SyntaxError) {
      return c.json({ error: "INVALID_REQUEST" }, 400);
    }
    return c.json({ error: "CHECKOUT_UNAVAILABLE" }, 503);
  });

  app.post("/api/campaigns/prepare", ...writes, async (c) => {
    const draft = campaignInput.parse(await c.req.json());
    return c.json(await c.var.checkout.prepare(c.var.wallet, c.var.key, draft));
  });
  app.post("/api/campaigns/:id/links", ...writes, async (c) => {
    const campaignId = campaignIdInput.parse(c.req.param("id"));
    z.strictObject({}).parse(await c.req.json());
    return c.json(await c.var.checkout.enroll(c.var.wallet, c.var.key, campaignId));
  });
  app.post("/api/orders/quote", ...writes, async (c) => {
    const input = quoteInput.parse(await c.req.json());
    return c.json(await c.var.checkout.quote(c.var.wallet, c.var.key, input));
  });
  app.get("/r/:code", limitAttempts(180), async (c) => {
    c.header("Cache-Control", "no-store");
    if (!checkout) return c.json({ error: "CHECKOUT_UNAVAILABLE" }, 503);
    return c.json(await checkout.resolve(referralCode.parse(c.req.param("code"))));
  });
  return app;
}
