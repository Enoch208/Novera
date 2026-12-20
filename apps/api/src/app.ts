import type { HttpBindings } from "@hono/node-server";
import { Hono } from "hono";
import { createWalletAuth } from "./auth/sessions.ts";
import type { createCheckout } from "./checkout/service.ts";
import { createAuthRoutes } from "./routes/auth.ts";
import { createCheckoutRoutes } from "./routes/checkout.ts";

export function createApi(webOrigin: string, checkout?: ReturnType<typeof createCheckout>) {
  const auth = createWalletAuth(webOrigin);
  const app = new Hono<{ Bindings: HttpBindings }>();
  app.get("/api/health", (c) => c.json({ status: "ok" }));
  app.route("/", createAuthRoutes(webOrigin, auth));
  app.route("/", createCheckoutRoutes(webOrigin, auth, checkout));
  return app;
}
