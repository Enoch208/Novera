import type { IncomingMessage } from "node:http";
import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { ZodError } from "zod";
import { createWalletAuth, sessionLifetimeSeconds } from "../auth/sessions.ts";
import { AuthCapacityError } from "../auth/wallet.ts";

const cookie = "__Host-novera_session";
const options = { path: "/", secure: true, httpOnly: true, sameSite: "Lax" } as const;
type Env = { Bindings: { incoming: IncomingMessage } };

function limitAttempts(max: number): MiddlewareHandler<Env> {
  const attempts = new Map<string, number>();
  let resetAt = 0;
  return async (c, next) => {
    const now = Date.now();
    if (now >= resetAt) {
      attempts.clear();
      resetAt = now + 300_000;
    }
    // Use the direct peer. Forwarding headers are not a trusted client identifier.
    const peer = c.env?.incoming?.socket.remoteAddress ?? "unknown";
    const count = attempts.get(peer) ?? 0;
    if (count >= max || (count === 0 && attempts.size >= 4_096)) {
      c.header("Retry-After", String(Math.ceil((resetAt - now) / 1000)));
      return c.json({ error: "Too many attempts. Try again later." }, 429);
    }
    attempts.set(peer, count + 1);
    await next();
  };
}

export function createAuthRoutes(webOrigin: string) {
  const app = new Hono<Env>().basePath("/api/auth");
  const auth = createWalletAuth(webOrigin);

  app.use("*", async (c, next) => {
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
  });
  app.use(
    "*",
    bodyLimit({
      maxSize: 4_096,
      onError: (c) => c.json({ error: "Request too large." }, 413),
    }),
  );

  app.onError((error, c) => {
    if (error instanceof SyntaxError || error instanceof ZodError) {
      return c.json({ error: "Invalid sign-in request." }, 400);
    }
    if (error instanceof AuthCapacityError) {
      return c.json({ error: "Sign-in is busy. Try again later." }, 503);
    }
    return c.json({ error: "Sign-in unavailable." }, 500);
  });

  app.post("/challenge", limitAttempts(15), async (c) => {
    return c.json(auth.issue(c.req.header("Origin"), await c.req.json()));
  });

  app.post("/verify", limitAttempts(30), async (c) => {
    const result = await auth.signIn(
      c.req.header("Origin"),
      await c.req.json(),
      getCookie(c, cookie),
    );
    if (!result) return c.json({ error: "Request a new wallet signature." }, 401);
    setCookie(c, cookie, result.token, { ...options, maxAge: sessionLifetimeSeconds });
    return c.json(result.session);
  });

  app.post("/session", async (c) => {
    const session = auth.resume(getCookie(c, cookie), await c.req.json());
    if (session) return c.json(session);
    deleteCookie(c, cookie, options);
    return c.json({ error: "Sign in again." }, 401);
  });

  app.post("/sign-out", (c) => {
    if (!auth.signOut(getCookie(c, cookie), c.req.header("X-CSRF-Token"))) {
      return c.json({ error: "Invalid sign-out token." }, 403);
    }
    deleteCookie(c, cookie, options);
    return c.body(null, 204);
  });

  return app;
}
