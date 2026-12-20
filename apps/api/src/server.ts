import { serve } from "@hono/node-server";
import { createApi } from "./app.ts";
import { configuredCheckout } from "./checkout/config.ts";

const webOrigin =
  process.env.WEB_ORIGIN ??
  (process.env.NODE_ENV === "production" ? "https://localhost:3000" : "http://localhost:3040");
const port = process.env.PORT ?? "8740";
if (!/^\d{1,5}$/.test(port) || Number(port) > 65_535) {
  throw new RangeError("PORT must be an integer from 0 to 65535.");
}

const checkout = configuredCheckout(webOrigin, process.env);
const app = createApi(webOrigin, checkout);

const server = serve(
  { fetch: app.fetch, hostname: "127.0.0.1", port: Number(port) },
  ({ address, port }) => {
    process.stdout.write(`Novera API listening on http://${address}:${String(port)}\n`);
  },
);

function shutdown() {
  server.close(() => checkout?.close());
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
