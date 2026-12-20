import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createApi } from "../src/app.ts";
import { mobileSession, withBrowserApi } from "./browser/session.ts";

const fresh = () => privateKeyToAccount(generatePrivateKey());
const live = process.argv.includes("--live");
const wallet = fresh();
await withBrowserApi(
  (origin) => createApi(origin, undefined, live ? undefined : () => Promise.resolve("missing")),
  async (origin, browser) => {
    const { request, signIn, refresh } = await mobileSession(browser, origin, wallet);
    const path = "/api/me/eligibility";
    await request(path, { status: 401 });
    await signIn();
    await request(path, { status: 403 });
    await refresh();
    const status = await request<{ status: string; mode: string }>(path, { consent: "lookup" });
    assert.equal(status.status, "missing");
    assert.equal(status.mode, "wallet");
    assert(!JSON.stringify(status).includes(wallet.address));
    await request("/api/auth/session", {
      body: { address: fresh().address, chainId: 400 },
      status: 401,
    });
    await request(path, { consent: "lookup", status: 401 });
    await signIn();
    await request("/api/auth/session", {
      body: { address: wallet.address, chainId: 1 },
      status: 401,
    });
    await request(path, { consent: "lookup", status: 401 });
    await signIn();
    await request("/api/auth/sign-out", { body: {}, status: 204 });
    await request(path, { consent: "lookup", status: 401 });
    process.stdout.write(
      JSON.stringify({
        browser: "mobile-emulation",
        network: live ? "Hub testnet" : "local",
        identity: live ? "ephemeral unlinked wallet" : "fixture",
        refresh: true,
        accountSwitch: true,
        networkSwitch: true,
        logout: true,
      }) + "\n",
    );
  },
);
