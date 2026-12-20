import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, expect, it } from "vitest";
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

async function client(offline = false) {
  const checkout = createCheckout({
    path: ":memory:",
    webOrigin: origin,
    address,
    signer,
    read: async () => {
      if (offline) throw new Error("internal RPC configuration");
      return { timestamp: 1000n, blockNumber: 30n };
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
  const cookie = response.headers.get("set-cookie")!.split(";")[0]!;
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
