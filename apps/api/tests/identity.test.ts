import { expect, it, vi } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createApi } from "../src/app.ts";
import { hubLookup } from "../src/identity/hub.ts";

const signer = privateKeyToAccount(generatePrivateKey());
const sub = "me1" + "a".repeat(38);
const main = "me1" + "b".repeat(38);
const info = { status: "DID_STATUS_ACTIVE", did: "opaque-example", address: main, subAccount: sub };
const ok = { hasMeId: true, info };
const missing = { hasMeId: false, info: null };
function fixture() {
  const identity = {
    getMeIdBySubAccount: vi.fn((): Promise<unknown> => Promise.resolve(ok)),
    getMeIdByDid: vi.fn((): Promise<unknown> => Promise.resolve(ok)),
    getMeIdByAddress: vi.fn((): Promise<unknown> => Promise.resolve(ok)),
  };
  const wallet = {
    convert0xToMeAddress: (a: string) => (a === signer.address ? sub : main),
    convertMeTo0xAddress: (a: string) => (a === sub ? signer.address : "0x" + "e".repeat(40)),
  };
  const lookup = hubLookup(() => Promise.resolve({ wallet, identity }), 50);
  return { lookup, identity };
}

it("checks all three Hub records for the authenticated signer", async () => {
  const { lookup, identity } = fixture();
  expect(await lookup(signer.address)).toBe("linked");
  expect(identity.getMeIdBySubAccount).toHaveBeenCalledWith(sub, "hub");
  expect(identity.getMeIdByDid).toHaveBeenCalledWith(info.did, "hub");
  expect(identity.getMeIdByAddress).toHaveBeenCalledWith(main, "hub");
});
it.each([
  [missing, "missing"],
  [{ hasMeId: true, info: { ...info, status: "DID_STATUS_INACTIVE" } }, "inactive"],
  [{ hasMeId: true, info: { ...info, status: "future" } }, "malformed"],
  [{ hasMeId: true, info: null }, "malformed"],
  [{ hasMeId: true, info: { ...info, did: " " } }, "malformed"],
  [{ hasMeId: true, info: { ...info, subAccount: main } }, "mismatch"],
  [{ hasMeId: false, info }, "malformed"],
] as const)("rejects missing or inconsistent bindings %#", async (raw, result) => {
  const { lookup, identity } = fixture();
  identity.getMeIdBySubAccount.mockResolvedValueOnce(raw);
  expect(await lookup(signer.address)).toBe(result);
  expect(identity.getMeIdByDid).not.toHaveBeenCalled();
});
it("keeps malformed, contradictory, timed out and missing lookups distinct", async () => {
  const { lookup, identity } = fixture();
  identity.getMeIdByDid.mockResolvedValueOnce({ hasMeId: true, info: { ...info, did: "another" } });
  expect(await lookup(signer.address)).toBe("mismatch");
  identity.getMeIdByAddress.mockResolvedValueOnce(missing);
  expect(await lookup(signer.address)).toBe("mismatch");
  identity.getMeIdByAddress.mockRejectedValueOnce(new Error(info.did));
  expect(await lookup(signer.address)).toBe("unavailable");
  identity.getMeIdBySubAccount.mockReturnValueOnce(new Promise(() => {}));
  expect(await lookup(signer.address)).toBe("unavailable");
});
it("only looks up the consenting session and exposes no identity payload", async () => {
  const lookup = vi.fn(() => Promise.resolve("linked" as const));
  const origin = "https://shop.example";
  const app = createApi(origin, undefined, lookup);
  const post = (path: string, body: unknown) =>
    app.request(origin + "/api/auth/" + path, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const account = { address: signer.address, chainId: 400 };
  const { nonce, message } = (await (await post("challenge", account)).json()) as {
    message: string;
    nonce: string;
  };
  const auth = await post("verify", {
    ...account,
    nonce,
    signature: await signer.signMessage({ message }),
  });
  const { csrfToken } = (await auth.json()) as { csrfToken: string };
  const cookie = auth.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) throw Error("Missing session cookie.");
  const headers = { origin, cookie, "X-CSRF-Token": csrfToken, "X-ME-ID-Consent": "lookup" };
  const path = origin + "/api/me/eligibility";
  expect((await app.request(path)).status).toBe(401);
  expect((await app.request(path, { headers: { ...headers, "X-ME-ID-Consent": "" } })).status).toBe(
    403,
  );
  expect((await app.request(path + "?address=" + main, { headers })).status).toBe(400);
  const browser = {
    cookie,
    "X-CSRF-Token": csrfToken,
    "X-ME-ID-Consent": "lookup",
    "Sec-Fetch-Site": "same-origin",
  };
  for (const patch of [
    { "Sec-Fetch-Site": "cross-site" },
    { "Sec-Fetch-Site": "same-site" },
    { origin: "null" },
    { origin: "https://elsewhere.example" },
    { "X-CSRF-Token": "" },
    { "X-ME-ID-Consent": "checkout" },
  ]) {
    expect((await app.request(path, { headers: { ...browser, ...patch } })).status).toBe(403);
  }
  expect(
    (await app.request("https://elsewhere.example/api/me/eligibility", { headers: browser }))
      .status,
  ).toBe(403);
  expect(lookup).not.toHaveBeenCalled();
  expect((await app.request(path, { headers: browser })).status).toBe(200);
  const result = await app.request(path, { headers });
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(lookup).toHaveBeenCalledWith(signer.address);
  expect(result.headers.get("cache-control")).toContain("no-store");
  expect(await result.json()).toEqual({
    status: "linked",
    mode: "wallet",
    network: "testnet",
    layer: "hub",
    checkedAt: expect.any(String) as unknown,
  });
});
