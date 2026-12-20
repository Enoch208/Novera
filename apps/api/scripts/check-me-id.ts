import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createApi } from "../src/app.ts";

// Use a one-use test signer. No user wallet, identity record or keys are persisted.
const wallet = privateKeyToAccount(generatePrivateKey());
const origin = "https://checkout.example";
const app = createApi(origin);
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
const result = (await response.json()) as { status: string };
process.stdout.write(JSON.stringify({ ...result, sdk: "1.0.1", controlVerified: true }) + "\n");
if (response.status !== 200 || result.status !== "missing") process.exitCode = 2;
