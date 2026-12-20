import type { IncomingMessage } from "node:http";
import type { MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";

export const cookie = "__Host-novera_session";
export type Env = { Bindings: { incoming: IncomingMessage } };

function directPeer(env?: Partial<Env["Bindings"]>) {
  return env?.incoming?.socket.remoteAddress ?? "unknown";
}

export function limitAttempts(max: number): MiddlewareHandler<Env> {
  const attempts = new Map<string, number>();
  let resetAt = 0;
  return async (c, next) => {
    const now = Date.now();
    if (now >= resetAt) {
      attempts.clear();
      resetAt = now + 300_000;
    }
    // Use the direct peer. Forwarding headers are not a trusted client identifier.
    const peer = directPeer(c.env);
    const count = attempts.get(peer) ?? 0;
    if (count >= max || (count === 0 && attempts.size >= 4_096)) {
      c.header("Retry-After", String(Math.ceil((resetAt - now) / 1000)));
      return c.json({ error: "Too many attempts. Try again later." }, 429);
    }
    attempts.set(peer, count + 1);
    await next();
  };
}

export function requireJsonOrigin(webOrigin: string): MiddlewareHandler<Env> {
  return async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (c.req.header("Origin") !== webOrigin) {
      return c.json({ error: "Origin not allowed." }, 403);
    }
    if (
      c.req.path !== "/api/auth/sign-out" &&
      !/^application\/json(?:;|$)/i.test(c.req.header("Content-Type") ?? "")
    ) {
      return c.json({ error: "Send a JSON request." }, 415);
    }
    await next();
  };
}

export const requestLimit = bodyLimit({
  maxSize: 4_096,
  onError: (c) => c.json({ error: "Request too large." }, 413),
});
