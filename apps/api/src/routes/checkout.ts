import { StatementUnavailable } from "../ledger/account.ts";
import { merchantCsv } from "../ledger/csv.ts";
import QRCode from "qrcode";
import {
  campaignIdInput,
  campaignInput,
  offerDraft,
  identityOfferDraft,
  transactionInput,
  transactionOperation,
  quoteInput,
  referralCode,
} from "@novera/protocol";
import { Hono, type MiddlewareHandler } from "hono";
import type { Address } from "viem";
import { z } from "zod";
import type { createWalletAuth } from "../auth/sessions.ts";
import type { createCheckout } from "../checkout/service.ts";
import { CheckoutError } from "../checkout/store.ts";
import {
  cookie,
  identityReadConsent,
  limitAttempts,
  requestLimit,
  requireJsonOrigin,
  type Env,
} from "./guards.ts";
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
    c.header("Cache-Control", "no-store");
    const session = auth.authorize(getCookie(c, cookie), c.req.header("X-CSRF-Token"));
    if (!session.ok) {
      return c.json(
        { error: session.status === 401 ? "SIGN_IN_REQUIRED" : "INVALID_CSRF" },
        session.status,
      );
    }
    if (c.req.method === "POST") {
      const key = requestKey.safeParse(c.req.header("Idempotency-Key"));
      if (!key.success) return c.json({ error: "INVALID_IDEMPOTENCY_KEY" }, 400);
      c.set("key", key.data);
    }
    if (!checkout) return c.json({ error: "CHECKOUT_UNAVAILABLE" }, 503);
    c.set("wallet", session.address);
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
    if (error instanceof StatementUnavailable)
      return c.json(
        { error: error.message, stale: true, lastSyncedBlock: error.lastSyncedBlock },
        503,
      );
    if (error instanceof CheckoutError) return c.json({ error: error.message }, error.status);
    if (error instanceof z.ZodError || error instanceof SyntaxError) {
      return c.json({ error: "INVALID_REQUEST" }, 400);
    }
    return c.json({ error: "CHECKOUT_UNAVAILABLE" }, 503);
  });

  const consent: MiddlewareHandler<CheckoutEnv> = async (c, next) => {
    if (c.var.checkout.profile === "meId" && c.req.header("X-ME-ID-Consent") !== "checkout")
      return c.json({ error: "CONSENT_REQUIRED" }, 403);
    await next();
  };
  app.get("/api/checkout/config", limitAttempts(180), (c) => {
    c.header("Cache-Control", "no-store");
    if (!checkout) return c.json({ error: "CHECKOUT_UNAVAILABLE" }, 503);
    return c.json(checkout.deployment);
  });
  app.get("/api/offers/:id", limitAttempts(120), async (c) => {
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    if (!checkout) return c.json({ error: "CHECKOUT_UNAVAILABLE" }, 503);
    return c.json(await checkout.publicOffer(campaignIdInput.parse(c.req.param("id"))));
  });
  app.post("/api/campaigns/prepare", ...writes, consent, async (c) => {
    const profileDraft = c.var.checkout.profile === "meId" ? identityOfferDraft : offerDraft;
    const draft = z.union([campaignInput, profileDraft]).parse(await c.req.json());
    return c.json(await c.var.checkout.prepare(c.var.wallet, c.var.key, draft));
  });
  app.post("/api/campaigns/:id/links", ...writes, consent, async (c) => {
    const campaignId = campaignIdInput.parse(c.req.param("id"));
    z.strictObject({}).parse(await c.req.json());
    return c.json(await c.var.checkout.enroll(c.var.wallet, c.var.key, campaignId));
  });
  app.post("/api/referrals/:code/activity", ...writes, async (c) => {
    const code = referralCode.parse(c.req.param("code"));
    const { event } = z
      .strictObject({ consent: z.literal(true), event: z.enum(["open", "checkoutStarted"]) })
      .parse(await c.req.json());
    return c.json(await c.var.checkout.recordActivity(c.var.wallet, c.var.key, code, event));
  });
  app.post("/api/orders/quote", ...writes, consent, async (c) => {
    const input = quoteInput.parse(await c.req.json());
    return c.json(await c.var.checkout.quote(c.var.wallet, c.var.key, input));
  });
  app.post("/api/transactions", ...writes, async (c) => {
    const input = transactionInput.parse(await c.req.json());
    return c.json(await c.var.checkout.track(c.var.wallet, c.var.key, input));
  });
  for (const [suffix, method] of [
    ["ready", "markReady"],
    ["proof", "publish"],
    ["proof/revoke", "revoke"],
  ] as const) {
    app.post("/api/orders/:id/" + suffix, ...writes, async (c) => {
      const orderId = campaignIdInput.parse(c.req.param("id"));
      z.strictObject({}).parse(await c.req.json());
      return c.json(await c.var.checkout[method](c.var.wallet, c.var.key, orderId));
    });
  }
  app.get("/proof/:publicId", limitAttempts(60), async (c) => {
    c.header("Cache-Control", "no-store");
    c.header("X-Robots-Tag", "noindex, nofollow");
    c.header("Referrer-Policy", "no-referrer");
    if (!checkout) return c.json({ error: "CHECKOUT_UNAVAILABLE" }, 503);
    return c.json(await checkout.proof(referralCode.parse(c.req.param("publicId"))));
  });
  const reads = [limitAttempts(180), authorize] as const;
  for (const path of ["attempts", "links", "actions"] as const) {
    app.get("/api/me/" + path, ...reads, (c) => {
      const { before } = z
        .strictObject({ before: campaignIdInput.optional() })
        .parse(c.req.query());
      return c.json(c.var.checkout[path](c.var.wallet, before));
    });
  }
  app.get("/api/me/links/:campaignId", limitAttempts(30), authorize, async (c) => {
    if (new URL(c.req.url).search) return c.json({ error: "INVALID_REQUEST" }, 400);
    return c.json(
      await c.var.checkout.linkDetails(
        c.var.wallet,
        campaignIdInput.parse(c.req.param("campaignId")),
      ),
    );
  });
  const recoverable = z.enum(["fund", "pay"]);
  app.get("/api/me/attempts/:operation", ...reads, (c) => {
    const operation = recoverable.parse(c.req.param("operation"));
    const { before } = z.strictObject({ before: campaignIdInput.optional() }).parse(c.req.query());
    return c.json(c.var.checkout.recoveryList(c.var.wallet, operation, before));
  });
  app.get("/api/me/attempts/:operation/:id", limitAttempts(30), authorize, async (c) => {
    if (new URL(c.req.url).search) return c.json({ error: "INVALID_REQUEST" }, 400);
    const operation = recoverable.parse(c.req.param("operation"));
    const id = campaignIdInput.parse(c.req.param("id"));
    return c.json(await c.var.checkout.recover(c.var.wallet, operation, id));
  });
  app.get("/api/me/dashboard/:role", ...reads, async (c) => {
    const role = z.enum(["seller", "buyer", "referrer"]).parse(c.req.param("role"));
    return c.json(await c.var.checkout.dashboard(c.var.wallet, role));
  });
  app.get("/api/me/settlement", ...reads, async (c) => {
    if (!c.var.checkout.statement) return c.json({ error: "LEDGER_UNAVAILABLE" }, 503);
    return c.json(await c.var.checkout.statement(c.var.wallet));
  });
  app.get("/api/me/settlement.csv", ...reads, async (c) => {
    if (!c.var.checkout.statement) return c.json({ error: "LEDGER_UNAVAILABLE" }, 503);
    const report = await c.var.checkout.statement(c.var.wallet);
    if (report.campaigns.length === 0) return c.json({ error: "NO_MERCHANT_CAMPAIGNS" }, 403);
    return c.body(merchantCsv(report), 200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="novera-testnet-campaigns.csv"',
      "X-Content-Type-Options": "nosniff",
    });
  });
  app.get("/api/transactions/preflight/:operation/:id", limitAttempts(30), authorize, async (c) => {
    if (new URL(c.req.url).search) return c.json({ error: "INVALID_REQUEST" }, 400);
    const operation = transactionOperation.parse(c.req.param("operation"));
    const id = campaignIdInput.parse(c.req.param("id"));
    if (
      (operation === "fund" || operation === "pay") &&
      c.var.checkout.profile === "meId" &&
      !identityReadConsent(c.req.raw, webOrigin, "checkout")
    )
      return c.json({ error: "CONSENT_REQUIRED" }, 403);
    return c.json(await c.var.checkout.preflight(c.var.wallet, operation, id));
  });
  app.get("/api/transactions/:id", ...reads, async (c) => {
    return c.json(
      await c.var.checkout.tracked(c.var.wallet, campaignIdInput.parse(c.req.param("id"))),
    );
  });
  app.get("/api/orders/:id/history", limitAttempts(30), authorize, async (c) => {
    if (new URL(c.req.url).search) return c.json({ error: "INVALID_REQUEST" }, 400);
    return c.json(
      await c.var.checkout.history(c.var.wallet, campaignIdInput.parse(c.req.param("id"))),
    );
  });
  app.get("/api/orders/:id", ...reads, async (c) => {
    return c.json(
      await c.var.checkout.order(c.var.wallet, campaignIdInput.parse(c.req.param("id"))),
    );
  });
  app.get("/api/campaigns/:id", ...reads, async (c) => {
    return c.json(
      await c.var.checkout.funding(c.var.wallet, campaignIdInput.parse(c.req.param("id"))),
    );
  });
  app.get("/r/:code/qr.png", limitAttempts(30), async (c) => {
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Content-Type-Options", "nosniff");
    if (!checkout) return c.json({ error: "CHECKOUT_UNAVAILABLE" }, 503);
    const url = checkout.referralUrl(referralCode.parse(c.req.param("code")));
    const png = await QRCode.toBuffer(url, {
      type: "png",
      width: 768,
      margin: 4,
      errorCorrectionLevel: "M",
    });
    return c.body(new Uint8Array(png), 200, {
      "Content-Type": "image/png",
      "Content-Disposition": 'inline; filename="novera-referral.png"',
    });
  });
  app.get("/r/:code", limitAttempts(180), async (c) => {
    c.header("Cache-Control", "no-store");
    if (!checkout) return c.json({ error: "CHECKOUT_UNAVAILABLE" }, 503);
    return c.json(await checkout.resolve(referralCode.parse(c.req.param("code"))));
  });
  return app;
}
