import { identityPolicy, type IdentityPolicy } from "../src/identity/policy.ts";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, expect, it, vi } from "vitest";
import { createApi } from "../src/app.ts";
import { configuredCheckout } from "../src/checkout/config.ts";
import { createCheckout } from "../src/checkout/service.ts";

const origin = "https://shop.example";
const owner = privateKeyToAccount(generatePrivateKey());
const signer = privateKeyToAccount(generatePrivateKey());
const address = privateKeyToAccount(generatePrivateKey()).address;
const draft = {
  item: "Coffee",
  price: "20",
  reward: "2",
  slots: "3",
  endsAt: "2000",
  pickupSeconds: 120,
  holdSeconds: 60,
};
const path = "/api/campaigns/prepare";
const opened: ReturnType<typeof createCheckout>[] = [];
afterEach(() => {
  for (const checkout of opened.splice(0)) checkout.close();
});

async function client(offline = false, identity?: IdentityPolicy) {
  const checkout = createCheckout({
    path: ":memory:",
    webOrigin: origin,
    ...(identity ? { identity } : {}),
    address,
    signer,
    read: () => {
      if (offline) throw new Error("internal RPC configuration");
      return Promise.resolve({ timestamp: 1000n, blockNumber: 30n });
    },
  });
  opened.push(checkout);
  const app = createApi(origin, checkout);
  const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
    app.request(origin + url, {
      method: "POST",
      headers: { origin, "content-type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const account = { address: owner.address, chainId: 400 };
  const challenge = await post("/api/auth/challenge", account);
  const { message, nonce } = (await challenge.json()) as { message: string; nonce: string };
  const response = await post("/api/auth/verify", {
    ...account,
    nonce,
    signature: await owner.signMessage({ message }),
  });
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) throw Error("Missing session cookie.");
  const { csrfToken } = (await response.json()) as { csrfToken: string };
  const headers = { cookie, "x-csrf-token": csrfToken, "idempotency-key": "prepare-test" };
  return { post, headers, app };
}

it("requires the authenticated wallet, CSRF token, expected origin and an idempotency key", async () => {
  const { post, headers } = await client();
  expect((await post(path, draft)).status).toBe(401);
  expect((await post(path, draft, { ...headers, "x-csrf-token": "" })).status).toBe(403);
  expect((await post(path, draft, { ...headers, origin: "https://other.example" })).status).toBe(
    403,
  );
  expect((await post(path, draft, { ...headers, "idempotency-key": "" })).status).toBe(400);
  const first = await post(path, draft, headers);
  expect(first.status).toBe(200);
  expect(first.headers.get("cache-control")).toBe("no-store");
  const data = await first.json();
  expect(data).toMatchObject({ transaction: { from: owner.address, to: address, value: "6" } });
  expect(await (await post(path, draft, headers)).json()).toEqual(data);
  const conflict = await post(path, { ...draft, slots: "4" }, headers);
  expect(conflict.status).toBe(409);
  expect(await conflict.json()).toEqual({ error: "KEY_CONFLICT" });
  expect((await post("/api/auth/sign-out", {}, headers)).status).toBe(204);
  expect((await post(path, draft, headers)).status).toBe(401);
});

it("rejects oversized requests and attempts to change wallet or payout fields", async () => {
  const { post, headers } = await client();
  expect((await post(path, "x".repeat(4097), headers)).status).toBe(413);
  expect((await post(path, draft, { ...headers, "content-type": "text/plain" })).status).toBe(415);
  expect((await post(path, "{", headers)).status).toBe(400);
  expect((await post(path, { ...draft, owner: address }, headers)).status).toBe(400);
  expect((await post("/api/orders/quote", { referrer: address }, headers)).status).toBe(400);
  expect(
    (await post("/api/campaigns/0x" + "a".repeat(64) + "/links", { referrer: address }, headers))
      .status,
  ).toBe(400);
});

it("returns a sanitized service error when the chain is unavailable", async () => {
  const { post, headers } = await client(true);
  const failed = await post(path, draft, headers);
  expect(failed.status).toBe(503);
  expect(await failed.json()).toEqual({ error: "CHECKOUT_UNAVAILABLE" });
});

it("leaves checkout disabled without credentials and rejects partial configuration", async () => {
  expect(configuredCheckout(origin, {})).toBeUndefined();
  expect(() => configuredCheckout(origin, { NOVERA_SETTLEMENT_ADDRESS: address })).toThrow(
    RangeError,
  );
  expect(() => configuredCheckout(origin, { NOVERA_PERMIT_SIGNER_KEY: "invalid" })).toThrow(
    RangeError,
  );
  const response = await createApi(origin).request(origin + "/r/" + "a".repeat(32));
  expect(response.status).toBe(503);
});

it("rate limits repeated link requests and leaves public reads independent", async () => {
  const { app, post, headers } = await client();
  const url = "/api/campaigns/0x" + "a".repeat(64) + "/links";
  for (let n = 0; n < 90; n++) expect((await post(url, {}, headers)).status).toBe(404);
  expect((await post(url, {}, headers)).status).toBe(429);
  const unknown = await app.request(origin + "/r/" + "a".repeat(32));
  expect(unknown.status).toBe(404);
  expect(unknown.headers.get("cache-control")).toBe("no-store");
});

const exported = {
  item: "Jollof & grilled chicken",
  pickup: "Campus Kitchen · Main gate",
  price: 20,
  reward: 2,
  slots: 5,
  hours: 24,
  pickupMinutes: 15,
  holdSeconds: 60,
  deposit: 10,
  status: "draft",
  mode: "wallet",
};

it("freezes an exported ME ID draft only on a matching deployment after consent", async () => {
  const resolve = vi.fn(() =>
    Promise.resolve({ status: "linked", did: "private-test-merchant" } as const),
  );
  const { post, headers } = await client(
    false,
    identityPolicy(address, generatePrivateKey(), resolve),
  );
  const input = { ...exported, mode: "meId" };
  const consent = { ...headers, "X-ME-ID-Consent": "checkout" };
  expect((await post(path, input, headers)).status).toBe(403);
  for (const invalid of [exported, { ...input, deposit: 9 }, { ...input, owner: owner.address }]) {
    expect((await post(path, invalid, consent)).status).toBe(400);
  }
  expect(resolve).not.toHaveBeenCalled();
  const prepared = await post(path, input, consent);
  expect(prepared.status).toBe(200);
  const data = await prepared.json();
  expect(data).toMatchObject({
    terms: { mode: 1, price: "200000000000", reward: "20000000000", endsAt: "87400" },
    permit: { mode: 1, fundingAmount: "100000000000" },
    transaction: { value: "100000000000" },
  });
  expect(JSON.stringify(data)).not.toContain("private-test-merchant");
  expect(await (await post(path, input, consent)).json()).toEqual(data);
  expect(resolve).toHaveBeenCalledExactlyOnceWith(owner.address);
});

it("freezes an exported wallet draft once against chain time and checks the displayed deposit", async () => {
  const { post, headers } = await client();
  for (const altered of [
    { mode: "meId" },
    { reward: 20, deposit: 100 },
    { deposit: 11 },
    { price: 1.2 },
    { pickup: "" },
    { owner: owner.address },
    { slots: 0 },
  ]) {
    expect((await post(path, { ...exported, ...altered }, headers)).status).toBe(400);
  }
  const response = await post(path, exported, headers);
  expect(response.status).toBe(200);
  const prepared = await response.json();
  expect(prepared).toMatchObject({
    terms: {
      price: "200000000000",
      reward: "20000000000",
      endsAt: "87400",
      pickupSeconds: 900,
      holdSeconds: 60,
    },
    permit: { fundingAmount: "100000000000" },
    transaction: { value: "100000000000" },
  });
  expect(await (await post(path, exported, headers)).json()).toEqual(prepared);
  expect((await post(path, { ...exported, hours: 12 }, headers)).status).toBe(409);
});

it("rejects unauthenticated settlement reads and client-supplied transaction fields", async () => {
  const { post, headers, app } = await client();
  const id = "0x" + "a".repeat(64);
  for (const route of ["transactions", "orders", "campaigns"]) {
    const url = origin + "/api/" + route + "/" + id;
    expect((await app.request(url)).status).toBe(401);
    expect((await app.request(url, { headers: { cookie: headers.cookie } })).status).toBe(403);
    expect((await app.request(url, { headers })).status).toBe(404);
  }
  const input = { operation: "fund", id, hash: id };
  for (const invalid of [
    { amount: "10" },
    { wallet: address },
    { hash: "0x11" },
    { operation: "transfer" },
    { operation: "withdraw", payee: address },
  ]) {
    expect((await post("/api/transactions", { ...input, ...invalid }, headers)).status).toBe(400);
  }
  expect((await post("/api/transactions", input, headers)).status).toBe(404);
});

it("keeps unverified withdrawal references private and idempotent across retries", async () => {
  const { post, headers, app } = await client();
  const path = "/api/transactions";
  const history = origin + "/api/me/actions";
  const id = "0x" + "a".repeat(64);
  const entry = { operation: "withdraw", id, hash: "0x" + "b".repeat(64) };
  expect((await app.request(history)).status).toBe(401);
  const first = await post(path, entry, headers);
  expect(first.status).toBe(200);
  const tracking = (await first.json()) as { trackingId: string };
  expect(Object.keys(tracking)).toEqual(["trackingId"]);
  expect(tracking.trackingId).toMatch(/^0x[0-9a-f]{64}$/);
  expect(
    await (await post(path, entry, { ...headers, "idempotency-key": "retry-tracking" })).json(),
  ).toEqual(tracking);
  expect((await post(path, { ...entry, hash: id }, headers)).status).toBe(409);
  const response = await app.request(history, { headers });
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    chainId: 400,
    mode: "wallet",
    contract: address,
    items: [{ ...entry, ...tracking }],
    next: null,
  });
  expect((await app.request(origin + path + "/" + tracking.trackingId, { headers })).status).toBe(
    503,
  );
});

it("requires separate checkout consent before any identity lookup, even on replay", async () => {
  const resolve = vi.fn(() =>
    Promise.resolve({ status: "linked", did: "private-test-account" } as const),
  );
  const { post, headers } = await client(
    false,
    identityPolicy(address, generatePrivateKey(), resolve),
  );
  for (const route of [
    path,
    "/api/campaigns/0x" + "a".repeat(64) + "/links",
    "/api/orders/quote",
  ]) {
    const result = await post(route, {}, { ...headers, "X-ME-ID-Consent": "lookup" });
    expect(result.status).toBe(403);
    expect(await result.json()).toEqual({ error: "CONSENT_REQUIRED" });
  }
  expect(resolve).not.toHaveBeenCalled();
  const consent = { ...headers, "X-ME-ID-Consent": "checkout" };
  const response = await post(path, draft, consent);
  expect(response.status).toBe(200);
  const data = await response.json();
  expect(data).toMatchObject({ terms: { mode: 1 }, permit: { mode: 1 } });
  expect(JSON.stringify(data)).not.toContain("private-test-account");
  expect(await (await post(path, draft, consent)).json()).toEqual(data);
  expect((await post(path, draft, headers)).status).toBe(403);
  expect(resolve).toHaveBeenCalledExactlyOnceWith(owner.address);
});
it.each([
  ["missing", 403, "ME_ID_MISSING"],
  ["mismatch", 403, "ME_ID_MISMATCH"],
  ["malformed", 503, "ME_ID_MALFORMED"],
  ["unavailable", 503, "ME_ID_UNAVAILABLE"],
  ["exception", 503, "ME_ID_UNAVAILABLE"],
] as const)(
  "rejects %s merchant identity without issuing a permit and allows retry",
  async (failure, status, error) => {
    let retry = false;
    const policy = identityPolicy(address, generatePrivateKey(), () => {
      if (retry) return Promise.resolve({ status: "linked", did: "private-test-merchant" });
      if (failure === "exception") throw Error("private-provider-details");
      return Promise.resolve({ status: failure });
    });
    const { post, headers, app } = await client(false, policy);
    const consent = { ...headers, "X-ME-ID-Consent": "checkout" };
    const response = await post(path, draft, consent);
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error });
    const attempts = await app.request(origin + "/api/me/attempts", { headers });
    expect(await attempts.json()).toMatchObject({ items: [] });
    retry = true;
    expect((await post(path, draft, consent)).status).toBe(200);
  },
);

it("avoids an identity lookup when the settlement network cannot be confirmed", async () => {
  const resolve = vi.fn(() => Promise.resolve({ status: "missing" } as const));
  const { post, headers } = await client(
    true,
    identityPolicy(address, generatePrivateKey(), resolve),
  );
  expect((await post(path, draft, { ...headers, "X-ME-ID-Consent": "checkout" })).status).toBe(503);
  expect(resolve).not.toHaveBeenCalled();
});
it("rejects unknown policy modes and reuse of the permit key", () => {
  const key = generatePrivateKey();
  const settings = {
    NOVERA_SETTLEMENT_ADDRESS: address,
    NOVERA_PERMIT_SIGNER_KEY: key,
    ME_EVM_RPC_URL: "https://rpc.example",
  };
  expect(() =>
    configuredCheckout(origin, { ...settings, NOVERA_ELIGIBILITY_MODE: "other" }),
  ).toThrow(RangeError);
  expect(() =>
    configuredCheckout(origin, {
      ...settings,
      NOVERA_ELIGIBILITY_MODE: "meId",
      NOVERA_ME_ID_KEY_V1: key,
    }),
  ).toThrow(RangeError);
});

it("requires a full deployment pin before enabling a separate checkout", () => {
  const settings = {
    NOVERA_SETTLEMENT_ADDRESS: address,
    NOVERA_PERMIT_SIGNER_KEY: generatePrivateKey(),
    NOVERA_ELIGIBILITY_MODE: "meId",
    ME_EVM_RPC_URL: "https://rpc.example",
  };
  expect(() => configuredCheckout(origin, settings)).toThrow(/Pin the deployment/);
  expect(() =>
    configuredCheckout(origin, {
      ...settings,
      NOVERA_DEPLOYMENT_TX: "0x" + "1".repeat(64),
      NOVERA_DEPLOYMENT_BLOCK: "1e5",
      NOVERA_RUNTIME_CODE_HASH: "0x" + "2".repeat(64),
    }),
  ).toThrow(/Pin the deployment/);
});

it("publishes only the configured deployment and refuses unconfirmed invitations", async () => {
  const { app, post, headers } = await client();
  const deployment = await app.request(origin + "/api/checkout/config");
  expect(await deployment.json()).toEqual({
    chainId: 400,
    contract: address,
    mode: "wallet",
    origin,
  });
  const result = await post(path, draft, headers);
  const { terms } = (await result.json()) as { terms: { campaignId: string } };
  const invitation = await app.request(origin + "/api/offers/" + terms.campaignId);
  expect(invitation.status).toBe(503);
  expect(invitation.headers.get("cache-control")).toBe("no-store");
  expect(await invitation.json()).toEqual({ error: "CHAIN_UNAVAILABLE" });
  expect((await app.request(origin + "/api/campaigns/" + terms.campaignId)).status).toBe(401);
});
