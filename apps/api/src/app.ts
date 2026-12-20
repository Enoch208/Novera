import { comparisonRoutes } from "./routes/comparison.ts";
import { judgeRoutes } from "./routes/judge.ts";
import { eligibilityRoutes } from "./routes/eligibility.ts";
import type { Lookup } from "./identity/hub.ts";
import type { HttpBindings } from "@hono/node-server";
import { Hono } from "hono";
import { createWalletAuth } from "./auth/sessions.ts";
import type { createCheckout } from "./checkout/service.ts";
import { createAuthRoutes } from "./routes/auth.ts";
import { createCheckoutRoutes } from "./routes/checkout.ts";

export function createApi(
  webOrigin: string,
  checkout?: ReturnType<typeof createCheckout>,
  lookup?: Lookup,
) {
  const auth = createWalletAuth(webOrigin);
  const app = new Hono<{ Bindings: HttpBindings }>();
  app.get("/api/health", (c) => c.json({ status: "ok" }));
  app.route("/", judgeRoutes());
  app.route("/", comparisonRoutes(webOrigin));
  app.route("/", createAuthRoutes(webOrigin, auth));
  app.route("/", eligibilityRoutes(webOrigin, auth, lookup, checkout?.profile));
  app.route("/", createCheckoutRoutes(webOrigin, auth, checkout));
  return app;
}
