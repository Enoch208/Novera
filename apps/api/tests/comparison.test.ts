import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { comparisonRoutes } from "../src/routes/comparison.ts";
import type { ResolveIdentity } from "../src/identity/hub.ts";
import { createWalletChallenges } from "../src/auth/wallet.ts";

const origin = "https://example.com";
async function setup(
  resolve: ResolveIdentity = () => Promise.resolve({ status: "linked", did: "sensitive" }),
) {
  const query = vi.fn(resolve);
  const app = comparisonRoutes(origin, query);
  const post = (body: object, path = "compare", consent = "lookup", site = origin) =>
    app.request(origin + "/api/identity/" + path, {
      method: "POST",
      headers: { origin: site, "Content-Type": "application/json", "X-ME-ID-Consent": consent },
      body: JSON.stringify(body),
    });
  const pair = randomUUID();
  const sign = async () => {
    const signer = privateKeyToAccount(generatePrivateKey());
    const wallet = { address: signer.address, chainId: 400 };
    const { message, nonce } = (await (await post({ pair, wallet }, "challenge")).json()) as {
      message: string;
      nonce: string;
    };
    expect(message).toContain(pair);
    expect(message).not.toContain("wants you to sign in");
    return { ...wallet, nonce, signature: await signer.signMessage({ message }) };
  };
  const body = { pair, first: await sign(), second: await sign(), consent: true };
  return { body, post, query };
}

describe("consenting wallet comparisons", () => {
  it("returns equality alone for a controlled resolver, even with concurrent replay", async () => {
    const { body, post, query } = await setup();
    const both = await Promise.all([post(body), post(body)]);
    expect(both.map((a) => a.status).sort()).toEqual([200, 400]);
    const result = both.find((a) => a.ok);
    if (!result) throw Error("No comparison succeeded");
    expect(result.headers.get("set-cookie")).toBeNull();
    expect(result.headers.get("cache-control")).toContain("no-store");
    expect(await result.json()).toEqual({
      first: "linked",
      second: "linked",
      relation: "same",
      checkedAt: expect.any(String) as unknown,
    });
    expect(query).toHaveBeenCalledTimes(2);
  });
  it("does not honor supplied identifiers, single-wallet or cross-purpose proofs", async () => {
    const { body, post, query } = await setup();
    expect((await post(body, "compare", "checkout")).status).toBe(403);
    expect((await post(body, "compare", "lookup", "https://other.example")).status).toBe(403);
    for (const input of [
      { did: "x" },
      { pair: randomUUID() },
      { consent: false },
      { second: body.first },
      { first: { ...body.first, address: body.second.address } },
      { second: { ...body.second, signature: body.first.signature } },
    ]) {
      expect((await post({ ...body, ...input })).status).toBe(400);
    }
    expect(query).not.toHaveBeenCalled();
    const auth = createWalletChallenges(origin);
    expect(await auth.verify(origin, body.first)).toBeNull();
  });
  it("rejects expired proofs before contact", async () => {
    vi.useFakeTimers();
    try {
      const { body, post, query } = await setup();
      vi.advanceTimersByTime(300001);
      expect((await post(body)).status).toBe(400);
      expect(query).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
  it("distinguishes unrelated IDs", async () => {
    const { body, post } = await setup((address) =>
      Promise.resolve({
        status: "linked",
        did: "sensitive" + address,
      }),
    );
    expect(await (await post(body)).json()).toMatchObject({ relation: "different" });
  });
  it.each(["missing", "mismatch", "malformed", "unavailable"] as const)(
    "does not infer equality on %s",
    async (status) => {
      const { body, post } = await setup(() => {
        if (status === "unavailable") return Promise.reject(Error("sensitive"));
        return Promise.resolve({ status });
      });
      expect(await (await post(body)).json()).toEqual({
        first: status,
        second: status,
        relation: "unverified",
        checkedAt: expect.any(String) as unknown,
      });
    },
  );
});
