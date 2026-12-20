import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { expect, it } from "vitest";

const entry = fileURLToPath(new URL("../src/server.ts", import.meta.url));
const origin = "https://shop.example";

it.each([
  { PORT: "65536", WEB_ORIGIN: origin },
  { PORT: "0", WEB_ORIGIN: "http://shop.example" },
])("rejects invalid server configuration before listening (%#)", (env) => {
  const server = spawnSync(process.execPath, [entry], { env, encoding: "utf8", timeout: 5_000 });
  expect(server.status).toBe(1);
  expect(server.stderr).toContain("RangeError");
  expect(server.stdout).not.toContain("listening");
});

it("starts in Node and completes wallet sign-in and sign-out over loopback", async () => {
  const server = spawn(process.execPath, [entry], { env: { PORT: "0", WEB_ORIGIN: origin } });
  const exit = once(server, "exit");
  const signal = AbortSignal.timeout(7_000);
  try {
    const [output] = await Promise.race([
      once(server.stdout, "data", { signal }) as Promise<unknown[]>,
      exit.then(([code]) => {
        throw new Error(`API exited before listening (code ${String(code)}).`);
      }),
    ]);
    const base = String(output).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (!base) throw new Error("Expected a loopback API address.");

    const health = await fetch(`${base}/api/health`, { signal });
    expect(await health.json()).toEqual({ status: "ok" });

    const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(`${base}/api/auth/${path}`, {
        method: "POST",
        headers: { origin, "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal,
      });

    const buyer = privateKeyToAccount(generatePrivateKey());
    const account = { address: buyer.address, chainId: 400 };
    const rejected = await post("challenge", account, { origin: "https://other.example" });
    expect(rejected.status).toBe(403);

    const challenge = await post("challenge", account);
    expect(challenge.status).toBe(200);
    const { message, nonce } = (await challenge.json()) as { message: string; nonce: string };
    expect(message).toContain(`URI: ${origin}`);
    const signature = await buyer.signMessage({ message });
    const verified = await post("verify", { ...account, nonce, signature });
    expect(verified.status).toBe(200);
    const session = (await verified.json()) as { csrfToken: string };

    // Node fetch has no browser cookie jar. Forward only the cookie name and value.
    const cookie = verified.headers.get("set-cookie")?.split(";")[0];
    if (!cookie) throw new Error("Expected a session cookie.");
    const resumed = await post("session", account, { cookie });
    expect(await resumed.json()).toMatchObject(account);

    const logout = await post("sign-out", {}, { cookie, "x-csrf-token": session.csrfToken });
    expect(logout.status).toBe(204);
    expect((await post("session", account, { cookie })).status).toBe(401);
  } finally {
    server.kill("SIGTERM");
    await exit;
  }
  expect(server.exitCode).toBe(0);
}, 10_000);
