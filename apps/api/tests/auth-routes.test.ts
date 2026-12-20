import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAuthRoutes } from "../src/routes/auth.ts";

const origin = "https://shop.example";
const buyer = privateKeyToAccount(generatePrivateKey());
const account = { address: buyer.address, chainId: 400 };

function client() {
  const app = createAuthRoutes(origin);
  return (path: string, body: unknown, headers: Record<string, string> = {}) =>
    app.request(`${origin}/api/auth/${path}`, {
      method: "POST",
      headers: { origin, "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
}

async function login() {
  const post = client();
  const challenge = await post("challenge", account);
  expect(challenge.status).toBe(200);
  const { nonce, message } = (await challenge.json()) as { nonce: string; message: string };
  const signature = await buyer.signMessage({ message });
  const proof = { ...account, nonce, signature };
  const response = await post("verify", proof);
  expect(response.status).toBe(200);
  const header = response.headers.get("set-cookie");
  if (!header) throw Error("Missing session header.");
  const cookie = header.split(";")[0];
  if (!cookie) throw Error("Missing session cookie.");
  const session = (await response.json()) as { csrfToken: string };
  return { post, proof, response, header, cookie, session };
}

afterEach(() => vi.useRealTimers());

describe("wallet auth HTTP routes", () => {
  it("keeps the session token in a host-only cookie and rejects reused proofs", async () => {
    const { post, proof, response, header, cookie, session } = await login();
    expect(header).toMatch(/^__Host-novera_session=[0-9a-f]{64};/);
    for (const attr of ["Secure", "HttpOnly", "Path=/", "SameSite=Lax", "Max-Age=86400"]) {
      expect(header).toContain(attr);
    }
    expect(header).not.toContain("Domain=");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(session).toEqual({
      ...account,
      csrfToken: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown,
      expiresAt: expect.any(String) as unknown,
    });
    expect(cookie).not.toContain(session.csrfToken);
    const replay = await post("verify", proof);
    expect(replay.status).toBe(401);
    expect(replay.headers.has("set-cookie")).toBe(false);
    expect((await post("session", account)).status).toBe(401);
    const resumed = await post("session", account, { cookie });
    expect(await resumed.json()).toEqual(session);
  });

  it("requires a matching origin and CSRF token to sign out", async () => {
    const { post, cookie, session } = await login();
    const headers = { cookie, "x-csrf-token": session.csrfToken };
    expect((await post("sign-out", {}, { cookie })).status).toBe(403);
    const denied = await post("sign-out", {}, { ...headers, origin: "https://other.example" });
    expect(denied.status).toBe(403);
    expect((await post("session", account, { cookie })).status).toBe(200);
    const logout = await post("sign-out", {}, headers);
    expect(logout.status).toBe(204);
    expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await post("session", account, { cookie })).status).toBe(401);
  });

  it("invalidates the previous cookie after a reported network change", async () => {
    const { post, cookie } = await login();
    const changed = await post("session", { ...account, chainId: 1 }, { cookie });
    expect(changed.status).toBe(401);
    expect(changed.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await post("session", account, { cookie })).status).toBe(401);
  });

  it("rejects invalid origins, payloads and content types before signing in", async () => {
    const post = client();
    expect((await post("challenge", account, { origin: "" })).status).toBe(403);
    expect((await post("challenge", "invalid")).status).toBe(400);
    expect((await post("challenge", { ...account, chainId: 1 })).status).toBe(400);
    expect((await post("challenge", "x".repeat(4097))).status).toBe(413);
    expect((await post("verify", {}, { "content-type": "text/plain" })).status).toBe(415);
  });

  it("limits challenges per peer independently of verification and resets after five minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const post = client();
    for (let i = 0; i < 15; i++) {
      expect((await post("challenge", account)).status).toBe(200);
    }
    const limited = await post("challenge", account, { "x-forwarded-for": "192.0.2.1" });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("300");
    expect((await post("verify", {})).status).toBe(401);
    vi.setSystemTime(Date.now() + 300_000);
    expect((await post("challenge", account)).status).toBe(200);
  });
});
