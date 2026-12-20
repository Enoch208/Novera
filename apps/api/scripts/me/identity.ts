import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createApi } from "../../src/app.ts";
import type { Lookup } from "../../src/identity/hub.ts";
import { readFileSync } from "node:fs";
import { z } from "zod";

// Use a one-use test signer. No user wallet, identity record or keys are persisted.
export function sdkVersion() {
  const file = new URL("../package.json", import.meta.resolve("meta-earth-js-sdk"));
  return z.object({ version: z.literal("1.0.1") }).parse(JSON.parse(readFileSync(file, "utf8")))
    .version;
}
export async function probeIdentity(lookup?: Lookup) {
  const wallet = privateKeyToAccount(generatePrivateKey());
  const origin = "https://checkout.example";
  const app = createApi(origin, undefined, lookup);
  const headers = { origin, "content-type": "application/json" };
  const post = (route: string, body: object) =>
    app.request(origin + "/api/auth/" + route, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  const identity = { address: wallet.address, chainId: 400 };
  const { message, nonce } = (await (await post("challenge", identity)).json()) as {
    message: string;
    nonce: string;
  };
  const auth = await post("verify", {
    ...identity,
    nonce,
    signature: await wallet.signMessage({ message }),
  });
  assert.equal(auth.status, 200);
  const { csrfToken } = (await auth.json()) as { csrfToken: string };
  const cookie = auth.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) throw Error("Missing session cookie.");
  const response = await app.request(origin + "/api/me/eligibility", {
    headers: { origin, cookie, "X-CSRF-Token": csrfToken, "X-ME-ID-Consent": "lookup" },
  });
  const result = z
    .object({
      status: z.enum(["linked", "missing", "mismatch", "malformed", "unavailable"]),
      mode: z.literal("wallet"),
      network: z.literal("testnet"),
      layer: z.literal("hub"),
      checkedAt: z.iso.datetime(),
    })
    .parse(await response.json());
  return { ...result, sdk: sdkVersion(), controlVerified: true as const };
}
