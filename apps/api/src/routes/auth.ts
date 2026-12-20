import { Hono } from "hono";
import { cookie, limitAttempts, requestLimit, requireJsonOrigin, type Env } from "./guards.ts";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { ZodError } from "zod";
import { createWalletAuth, sessionLifetimeSeconds } from "../auth/sessions.ts";
import { AuthCapacityError } from "../auth/wallet.ts";

const options = { path: "/", secure: true, httpOnly: true, sameSite: "Lax" } as const;

export function createAuthRoutes(webOrigin: string, auth = createWalletAuth(webOrigin)) {
  const app = new Hono<Env>().basePath("/api/auth");
  app.use("*", requireJsonOrigin(webOrigin), requestLimit);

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
