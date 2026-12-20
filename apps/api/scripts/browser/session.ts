import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { metaEarthTestnetId } from "@novera/protocol";
import { chromium, type Browser } from "playwright-core";
import type { PrivateKeyAccount } from "viem/accounts";
import type { createApi } from "../../src/app.ts";

// Exercise the API on an ephemeral HTTPS loopback origin. No production
// cookies, wallet extensions or application assets enter this browser.
export async function withBrowserApi(
  setup: (origin: string) => ReturnType<typeof createApi>,
  run: (origin: string, browser: Browser) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), "novera-https-"));
  try {
    const key = join(dir, "key.pem"),
      cert = join(dir, "cert.pem");
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        key,
        "-out",
        cert,
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
      ],
      { stdio: "ignore" },
    );
    let app: ReturnType<typeof createApi> | undefined;
    const server = serve({
      hostname: "127.0.0.1",
      port: 0,
      createServer,
      serverOptions: { key: await readFile(key), cert: await readFile(cert) },
      fetch: (request, env) => app?.fetch(request, env) ?? new Response(null, { status: 503 }),
    });
    try {
      await once(server, "listening");
      const address = server.address();
      assert(address && typeof address !== "string");
      const origin = "https://127.0.0.1:" + String(address.port);
      app = setup(origin);
      const executablePath = process.env.NOVERA_TEST_CHROME;
      const browser = await chromium.launch({
        headless: true,
        ...(executablePath ? { executablePath } : { channel: "chrome" }),
      });
      try {
        await run(origin, browser);
      } finally {
        await browser.close();
      }
    } finally {
      server.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function mobileSession(browser: Browser, origin: string, wallet: PrivateKeyAccount) {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
    serviceWorkers: "block",
  });
  await context.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  const page = await context.newPage();
  await page.goto(origin + "/api/health");
  let csrf: string | undefined;
  const account = { address: wallet.address, chainId: metaEarthTestnetId };
  type Options = { body?: object; key?: string; consent?: "lookup" | "checkout"; status?: number };
  async function request<T>(path: string, options: Options = {}): Promise<T> {
    const { body, key, consent, status = 200 } = options;
    const headers: Record<string, string> = {};
    if (csrf) headers["X-CSRF-Token"] = csrf;
    if (key) headers["Idempotency-Key"] = key;
    if (consent) headers["X-ME-ID-Consent"] = consent;
    if (body) headers["Content-Type"] = "application/json";
    // The browser supplies Origin, Fetch Metadata and the HttpOnly cookie.
    const response = await page.evaluate(
      async ({ path, body, headers }) => {
        const result = await fetch(path, {
          headers,
          cache: "no-store",
          credentials: "same-origin",
          ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
        });
        return { status: result.status, text: await result.text() };
      },
      { path, body, headers },
    );
    assert.equal(
      response.status,
      status,
      path.split("/").slice(0, 3).join("/") + " HTTP " + String(response.status),
    );
    return (response.text ? JSON.parse(response.text) : undefined) as T;
  }
  async function signIn() {
    const { message, nonce } = await request<{ message: string; nonce: string }>(
      "/api/auth/challenge",
      { body: account },
    );
    assert(message.includes("URI: " + origin));
    assert(message.includes("Chain ID: " + String(account.chainId)));
    const body = { ...account, nonce, signature: await wallet.signMessage({ message }) };
    const verified = await request<{ csrfToken: string; address: string }>("/api/auth/verify", {
      body,
    });
    assert.equal(verified.address, wallet.address);
    csrf = verified.csrfToken;
    const cookies = await context.cookies(origin);
    assert.equal(cookies.length, 1);
    const [cookie] = cookies;
    assert(
      cookie?.httpOnly &&
        cookie.secure &&
        cookie.sameSite === "Lax" &&
        cookie.name === "__Host-novera_session",
    );
    await request("/api/auth/verify", { body, status: 401 });
  }
  async function refresh() {
    csrf = undefined;
    await page.reload();
    const resumed = await request<{ csrfToken: string; address: string }>("/api/auth/session", {
      body: account,
    });
    assert.equal(resumed.address, wallet.address);
    csrf = resumed.csrfToken;
  }
  return { request, signIn, refresh, page };
}
