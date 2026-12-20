import { serve, type HttpBindings } from "@hono/node-server";
import { Hono } from "hono";
import { createAuthRoutes } from "./routes/auth.ts";

const webOrigin = process.env.WEB_ORIGIN ?? "https://localhost:3000";
const port = process.env.PORT ?? "8740";
if (!/^\d{1,5}$/.test(port) || Number(port) > 65_535) {
  throw new RangeError("PORT must be an integer from 0 to 65535.");
}

const app = new Hono<{ Bindings: HttpBindings }>();
app.get("/api/health", (c) => c.json({ status: "ok" }));
app.route("/", createAuthRoutes(webOrigin));

const server = serve(
  { fetch: app.fetch, hostname: "127.0.0.1", port: Number(port) },
  ({ address, port }) => console.log(`Novera API listening on http://${address}:${port}`),
);

function shutdown() {
  server.close();
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
