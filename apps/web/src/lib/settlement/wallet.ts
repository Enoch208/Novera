import { z } from "zod";
import { getAddress, toHex, type Address, type Hex } from "viem";
import { createSiweMessage, parseSiweMessage } from "viem/siwe";
import { comparisonMessage, signInStatement, metaEarthTestnetId } from "@novera/protocol";
import { walletAddress, bytes, type Deployment } from "./offer";

export class CheckoutIssue extends Error {}
export class StaleLedger extends CheckoutIssue {
  readonly lastBlock: string | null;
  constructor(lastBlock: string | null) {
    super("LEDGER_UNAVAILABLE");
    this.lastBlock = lastBlock;
  }
}
export interface Wallet {
  request(arg: { method: string; params?: unknown[] }): Promise<unknown>;
  on?(event: string, handler: () => void): void;
  removeListener?(event: string, handler: () => void): void;
}
export function browserWallet(): Wallet {
  const provider = (window as unknown as { ethereum?: Wallet }).ethereum;
  if (!provider?.request) throw new CheckoutIssue("NO_WALLET");
  return provider;
}
export function rejected(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && error.code === 4001;
}
export async function request(
  path: string,
  options: { body?: object; key?: string; csrf?: string; consent?: boolean | "lookup" } = {},
): Promise<unknown> {
  const headers: Record<string, string> = {};
  if (options.body) headers["content-type"] = "application/json";
  if (options.csrf) headers["X-CSRF-Token"] = options.csrf;
  if (options.key) headers["Idempotency-Key"] = options.key;
  if (options.consent)
    headers["X-ME-ID-Consent"] = options.consent === "lookup" ? "lookup" : "checkout";
  const response = await fetch("/api/settlement/" + path, {
    headers,
    cache: "no-store",
    credentials: "same-origin",
    redirect: "error",
    referrerPolicy: "origin",
    signal: AbortSignal.timeout(30000),
    ...(options.body ? { method: "POST", body: JSON.stringify(options.body) } : {}),
  });
  if (response.status === 204) return;
  const data: unknown = await response.json();
  if (!response.ok) {
    if (response.status === 503) {
      const stale = z
        .object({
          stale: z.literal(true),
          lastSyncedBlock: z
            .string()
            .regex(/^\d{1,78}$/)
            .nullable(),
        })
        .safeParse(data);
      if (stale.success) throw new StaleLedger(stale.data.lastSyncedBlock);
    }
    const code = z.object({ error: z.string() }).safeParse(data);
    throw new CheckoutIssue(
      response.status === 401
        ? "SIGN_IN_REQUIRED"
        : response.status === 429
          ? "RATE_LIMITED"
          : code.success
            ? code.data.error
            : "CHECKOUT_UNAVAILABLE",
    );
  }
  return data;
}
export async function assertWallet(provider: Wallet, address: Address) {
  const [chain, accounts] = await Promise.all([
    provider.request({ method: "eth_chainId" }),
    provider.request({ method: "eth_accounts" }),
  ]);
  if (typeof chain !== "string" || Number(chain) !== metaEarthTestnetId)
    throw new CheckoutIssue("WRONG_CHAIN");
  if (
    !Array.isArray(accounts) ||
    typeof accounts[0] !== "string" ||
    getAddress(accounts[0]) !== address
  )
    throw new CheckoutIssue("ACCOUNT_CHANGED");
}
const authSession = z.object({
  address: walletAddress,
  chainId: z.literal(metaEarthTestnetId),
  csrfToken: z.string().regex(/^[a-f0-9]{64}$/),
});
const challenge = z.object({
  message: z.string(),
  nonce: z.string().regex(/^[a-f0-9]{48}$/),
  expiresAt: z.iso.datetime(),
});
export type Session = z.infer<typeof authSession>;
export function checkComparison(
  input: unknown,
  app: Deployment,
  address: Address,
  statement: string,
) {
  const { message, nonce, expiresAt } = challenge.parse(input);

  const expires = Date.parse(expiresAt);
  if (
    expires <= Date.now() ||
    expires > Date.now() + 330000 ||
    message !== comparisonMessage(statement, app.origin, address, app.chainId, nonce, expiresAt)
  )
    throw new CheckoutIssue("INVALID_CHALLENGE");
  return { message, nonce, expires };
}
export function checkChallenge(input: unknown, app: Deployment, address: Address) {
  const { message, nonce, expiresAt } = challenge.parse(input);
  const { issuedAt } = parseSiweMessage(message);
  const expirationTime = new Date(expiresAt);
  if (
    !issuedAt ||
    issuedAt.getTime() > Date.now() + 30000 ||
    expirationTime.getTime() <= Date.now() ||
    expirationTime.getTime() - issuedAt.getTime() !== 300000 ||
    message !==
      createSiweMessage({
        address,
        chainId: app.chainId,
        domain: new URL(app.origin).host,
        uri: app.origin,
        version: "1",
        nonce,
        statement: signInStatement,
        issuedAt,
        expirationTime,
      })
  )
    throw new CheckoutIssue("INVALID_CHALLENGE");
  return { message, nonce };
}
export async function signIn(
  app: Deployment,
  wallet: Wallet,
  expected?: Address,
): Promise<Session> {
  if (window.location.origin !== app.origin) throw new CheckoutIssue("INVALID_ORIGIN");
  const accounts = await wallet.request({ method: "eth_requestAccounts" });
  const address = walletAddress.parse(Array.isArray(accounts) ? accounts[0] : null);
  if (expected && address !== expected) throw new CheckoutIssue("ACCOUNT_CHANGED");
  await assertWallet(wallet, address);
  const body = { address, chainId: app.chainId };
  let result: unknown;
  try {
    result = await request("auth/session", { body });
  } catch (error) {
    if (!(error instanceof CheckoutIssue && error.message === "SIGN_IN_REQUIRED")) throw error;
    const { message, nonce } = checkChallenge(
      await request("auth/challenge", { body }),
      app,
      address,
    );
    await assertWallet(wallet, address);
    const signature = bytes.parse(
      await wallet.request({ method: "personal_sign", params: [toHex(message), address] }),
    );
    await assertWallet(wallet, address);
    result = await request("auth/verify", { body: { ...body, nonce, signature } });
  }
  const session = authSession.parse(result);
  if (session.address !== address) throw new CheckoutIssue("ACCOUNT_CHANGED");
  await assertWallet(wallet, address);
  return session;
}
export async function switchNetwork() {
  await browserWallet().request({
    method: "wallet_switchEthereumChain",
    params: [{ chainId: toHex(metaEarthTestnetId) }],
  });
}
export function send(
  wallet: Wallet,
  transaction: { from: Address; to: Address; value: string; data: Hex },
) {
  return wallet.request({
    method: "eth_sendTransaction",
    params: [
      {
        from: transaction.from,
        to: transaction.to,
        chainId: toHex(metaEarthTestnetId),
        data: transaction.data,
        value: toHex(BigInt(transaction.value)),
      },
    ],
  });
}
