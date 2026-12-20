import { randomBytes } from "node:crypto";
import { verifyMessage, type Address } from "viem";
import { createSiweMessage } from "viem/siwe";
import {
  comparisonMessage,
  signInStatement,
  walletChallengeInput,
  walletProofInput,
} from "@novera/protocol";

const lifetimeMs = 5 * 60_000;
const maxPending = 1_024;

export class AuthCapacityError extends Error {}

interface PendingChallenge {
  address: Address;
  message: string;
  statement: string;
  expiresAt: number;
}

/** Single-process challenge store. Use one instance per configured web origin. */
export function createWalletChallenges(webOrigin: string) {
  const url = URL.parse(webOrigin);
  // Local previews still require an exact origin, secure cookie and signed challenge.
  const preview =
    process.env.NODE_ENV !== "production" &&
    url?.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!url || (!preview && url.protocol !== "https:") || url.origin !== webOrigin) {
    throw new RangeError("Configure an HTTPS origin without a path.");
  }
  const domain = url.host;
  const pending = new Map<string, PendingChallenge>();

  function issue(origin: string | undefined, input: unknown, statement = signInStatement) {
    if (origin !== webOrigin) throw new Error("Sign-in origin is not allowed.");
    const { address, chainId } = walletChallengeInput.parse(input);
    const now = Date.now();
    for (const [nonce, challenge] of pending) {
      if (challenge.expiresAt <= now) pending.delete(nonce);
    }
    if (pending.size >= maxPending)
      throw new AuthCapacityError("Too many pending wallet challenges.");

    const nonce = randomBytes(24).toString("hex");
    const expiresAt = new Date(now + lifetimeMs);
    const message =
      statement !== signInStatement
        ? comparisonMessage(statement, webOrigin, address, chainId, nonce, expiresAt.toISOString())
        : createSiweMessage({
            address,
            chainId,
            domain,
            uri: webOrigin,
            version: "1",
            nonce,
            statement,
            issuedAt: new Date(now),
            expirationTime: expiresAt,
          });
    pending.set(nonce, { address, message, statement, expiresAt: expiresAt.getTime() });
    return { nonce, message, expiresAt: expiresAt.toISOString() };
  }

  async function verify(origin: string | undefined, input: unknown, statement = signInStatement) {
    if (origin !== webOrigin) return null;
    const proof = walletProofInput.safeParse(input);
    if (!proof.success) return null;
    const { nonce, signature, address, chainId } = proof.data;
    const challenge = pending.get(nonce);
    if (
      !challenge ||
      challenge.statement !== statement ||
      challenge.address !== address ||
      challenge.expiresAt <= Date.now()
    ) {
      return null;
    }

    const valid = await verifyMessage({ address, message: challenge.message, signature }).catch(
      () => false,
    );
    // Recheck after the async verification. Only one concurrent request may consume the nonce.
    if (!valid || challenge.expiresAt <= Date.now() || !pending.delete(nonce)) return null;
    return { address, chainId };
  }

  return { issue, verify };
}
