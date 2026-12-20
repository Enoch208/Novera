import { afterEach, describe, expect, it, vi } from "vitest";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createWalletAuth } from "../src/auth/sessions.ts";

const origin = "https://shop.example";
const buyer = privateKeyToAccount(generatePrivateKey());
const account = { address: buyer.address, chainId: 400 };

async function signIn(auth: ReturnType<typeof createWalletAuth>, previousToken?: string) {
  const { nonce, message } = auth.issue(origin, account);
  const signature = await buyer.signMessage({ message });
  const result = await auth.signIn(origin, { ...account, nonce, signature }, previousToken);
  if (!result) throw new Error("Expected successful sign-in");
  return result;
}

afterEach(() => vi.useRealTimers());

describe("wallet sessions", () => {
  it("rotates the cookie and CSRF token only after successful verification", async () => {
    const auth = createWalletAuth(origin);
    const first = await signIn(auth);
    expect(first.session).not.toHaveProperty("token");
    expect(auth.resume(first.token, account)).toEqual(first.session);
    expect(await auth.signIn(origin, {}, first.token)).toBeNull();
    expect(auth.resume(first.token, account)).toEqual(first.session);
    const next = await signIn(auth, first.token);
    expect(next.token).not.toBe(first.token);
    expect(next.session.csrfToken).not.toBe(first.session.csrfToken);
    expect(auth.resume(first.token, account)).toBeNull();
    expect(auth.resume(next.token, account)).toEqual(next.session);
  });

  it("does not extend the 24-hour lifetime when resuming", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const auth = createWalletAuth(origin);
    const { token, session } = await signIn(auth);
    const expiry = Date.now() + 86_400_000;
    expect(Date.parse(session.expiresAt)).toBe(expiry);
    vi.setSystemTime(expiry - 1);
    expect(auth.resume(token, account)).toEqual(session);
    vi.setSystemTime(expiry);
    expect(auth.resume(token, account)).toBeNull();
  });

  it.each([{ chainId: 1 }, { address: privateKeyToAccount(generatePrivateKey()).address }])(
    "revokes a session after a wallet or network change (%#)",
    async (change) => {
      const auth = createWalletAuth(origin);
      const { token } = await signIn(auth);
      expect(auth.resume(token, { ...account, ...change })).toBeNull();
      expect(auth.resume(token, account)).toBeNull();
    },
  );

  it("isolates device sessions and requires the matching CSRF token for sign-out", async () => {
    const auth = createWalletAuth(origin);
    const first = await signIn(auth);
    const other = await signIn(auth);
    expect(auth.signOut(first.token, undefined)).toBe(false);
    expect(auth.signOut(first.token, other.session.csrfToken)).toBe(false);
    expect(auth.resume(first.token, account)).toEqual(first.session);
    expect(auth.signOut(first.token, first.session.csrfToken)).toBe(true);
    expect(auth.signOut(first.token, first.session.csrfToken)).toBe(true);
    expect(auth.resume(first.token, account)).toBeNull();
    expect(auth.resume(other.token, account)).toEqual(other.session);
  });
});
