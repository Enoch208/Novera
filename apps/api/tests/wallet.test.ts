import { afterEach, describe, expect, it, vi } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { parseSiweMessage } from "viem/siwe";
import { createWalletChallenges } from "../src/auth/wallet.ts";

const origin = "https://shop.example:8443";
const buyer = privateKeyToAccount(generatePrivateKey());
const other = privateKeyToAccount(generatePrivateKey());
const account = { address: buyer.address, chainId: 400 };

async function signedChallenge() {
  const service = createWalletChallenges(origin);
  const challenge = service.issue(origin, account);
  const signature = await buyer.signMessage({ message: challenge.message });
  const proof = { ...account, nonce: challenge.nonce, signature };
  return { service, challenge, proof };
}

afterEach(() => vi.useRealTimers());

describe("wallet ownership", () => {
  it("binds the sign-in intent, account, domain, chain and five-minute window", async () => {
    const { service, challenge, proof } = await signedChallenge();
    const fields = parseSiweMessage(challenge.message);
    expect(fields).toMatchObject({
      ...account,
      uri: origin,
      domain: "shop.example:8443",
      nonce: challenge.nonce,
      statement: "Sign in to Novera. This request does not authorize a transaction.",
      expirationTime: new Date(challenge.expiresAt),
    });
    if (!fields.issuedAt) throw Error("Missing issued time.");
    expect(Date.parse(challenge.expiresAt) - fields.issuedAt.getTime()).toBe(300_000);
    await expect(service.verify(origin, proof)).resolves.toEqual(account);
    await expect(service.verify(origin, proof)).resolves.toBeNull();
  });

  it("allows only one of two concurrent submissions", async () => {
    const { service, proof } = await signedChallenge();
    const results = await Promise.all([
      service.verify(origin, proof),
      service.verify(origin, proof),
    ]);
    expect(results.filter(Boolean)).toEqual([account]);
  });

  it("rejects signatures from another wallet or for another message", async () => {
    const { service, challenge, proof } = await signedChallenge();
    const signatures = [
      await other.signMessage({ message: challenge.message }),
      await buyer.signMessage({ message: challenge.message.replace("Novera", "Other") }),
      `0x${"00".repeat(65)}`,
    ];
    for (const signature of signatures) {
      await expect(service.verify(origin, { ...proof, signature })).resolves.toBeNull();
    }
    await expect(service.verify(origin, proof)).resolves.toEqual(account);
  });

  it("rejects a new nonce, changed account or different network", async () => {
    const { service, proof } = await signedChallenge();
    const { nonce } = service.issue(origin, account);
    expect(nonce).not.toBe(proof.nonce);
    for (const change of [{ nonce }, { address: other.address }, { chainId: 1 }]) {
      await expect(service.verify(origin, { ...proof, ...change })).resolves.toBeNull();
    }
  });

  it("rejects a proof exactly at expiry", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { service, challenge, proof } = await signedChallenge();
    vi.setSystemTime(new Date(challenge.expiresAt));
    await expect(service.verify(origin, proof)).resolves.toBeNull();
  });

  it("frees pending capacity when challenges expire", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const service = createWalletChallenges(origin);
    for (let i = 0; i < 1_024; i++) service.issue(origin, account);
    expect(() => service.issue(origin, account)).toThrow("Too many pending");
    vi.setSystemTime(Date.now() + 300_000);
    expect(service.issue(origin, account).nonce).toHaveLength(48);
  });

  it("rechecks expiry while a signature is being verified", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { service, challenge, proof } = await signedChallenge();
    const pending = service.verify(origin, proof);
    vi.setSystemTime(new Date(challenge.expiresAt));
    await expect(pending).resolves.toBeNull();
  });

  it.each([undefined, "https://shop.example", "https://other.example"])(
    "rejects missing or mismatched request origins (%#)",
    async (untrusted) => {
      const { service, proof } = await signedChallenge();
      expect(() => service.issue(untrusted, account)).toThrow("origin");
      await expect(service.verify(untrusted, proof)).resolves.toBeNull();
    },
  );

  it.each(["http://shop.example", "https://shop.example/buy", "https://user@shop.example"])(
    "rejects invalid web origin configuration (%#)",
    (invalid) => {
      expect(() => createWalletChallenges(invalid)).toThrow(RangeError);
    },
  );
});

it("permits exact loopback previews and keeps deployed sign-in HTTPS only", () => {
  const local = "http://localhost:3040";
  vi.stubEnv("NODE_ENV", "development");
  try {
    const service = createWalletChallenges(local);
    expect(service.issue(local, account).message).toContain("URI: " + local);
    expect(() => service.issue("http://localhost:3000", account)).toThrow();
    expect(() => createWalletChallenges("http://localhost.example:3040")).toThrow();
    vi.stubEnv("NODE_ENV", "production");
    expect(() => createWalletChallenges(local)).toThrow();
  } finally {
    vi.unstubAllEnvs();
  }
});
