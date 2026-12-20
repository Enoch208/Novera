import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { walletChallengeInput, type WalletAccount } from "@novera/protocol";
import { AuthCapacityError, createWalletChallenges } from "./wallet.ts";

export const sessionLifetimeSeconds = 86_400;
const maxSessions = 4_096;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

type Session = WalletAccount & { csrfToken: string; expiresAt: number };

function describeSession(session: Session) {
  return { ...session, expiresAt: new Date(session.expiresAt).toISOString() };
}

/** Sessions and challenges share the lifetime of this API process. */
export function createWalletAuth(webOrigin: string) {
  const challenges = createWalletChallenges(webOrigin);
  const sessions = new Map<string, Session>();

  function lookup(token: string | undefined) {
    if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
    const key = digest(token);
    const session = sessions.get(key);
    if (!session) return null;
    if (session.expiresAt <= Date.now()) {
      sessions.delete(key);
      return null;
    }
    return { key, session };
  }

  async function signIn(origin: string | undefined, proof: unknown, previousToken?: string) {
    const account = await challenges.verify(origin, proof);
    if (!account) return null;

    const previous = lookup(previousToken);
    if (previous) sessions.delete(previous.key);
    const now = Date.now();
    if (sessions.size >= maxSessions) {
      for (const [key, session] of sessions) {
        if (session.expiresAt <= now) sessions.delete(key);
      }
      if (sessions.size >= maxSessions)
        throw new AuthCapacityError("Too many active wallet sessions.");
    }

    const token = randomBytes(32).toString("hex");
    const session = {
      ...account,
      csrfToken: randomBytes(32).toString("hex"),
      expiresAt: now + sessionLifetimeSeconds * 1000,
    };
    sessions.set(digest(token), session);
    return { token, session: describeSession(session) };
  }

  function resume(token: string | undefined, wallet: unknown) {
    const current = lookup(token);
    if (!current) return null;
    const { key, session } = current;
    const account = walletChallengeInput.safeParse(wallet);
    if (
      !account.success ||
      account.data.address !== session.address ||
      !Object.is(account.data.chainId, session.chainId)
    ) {
      sessions.delete(key);
      return null;
    }
    return describeSession(session);
  }

  function matchesCsrf(session: Session, csrf: string | undefined) {
    return (
      !!csrf &&
      /^[0-9a-f]{64}$/.test(csrf) &&
      timingSafeEqual(Buffer.from(csrf), Buffer.from(session.csrfToken))
    );
  }

  function authorize(token: string | undefined, csrf: string | undefined) {
    const current = lookup(token);
    if (!current) return { ok: false, status: 401 } as const;
    if (!matchesCsrf(current.session, csrf)) return { ok: false, status: 403 } as const;
    const { address, chainId } = current.session;
    return { ok: true, address, chainId } as const;
  }

  function signOut(token: string | undefined, csrf: string | undefined) {
    const current = lookup(token);
    if (!current) return true;
    if (!matchesCsrf(current.session, csrf)) return false;
    return sessions.delete(current.key);
  }

  return { issue: challenges.issue, signIn, resume, authorize, signOut };
}
