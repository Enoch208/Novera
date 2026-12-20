import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { Address, Hex } from "viem";

export class CheckoutError extends Error {
  readonly status: 403 | 404 | 409 | 503;

  constructor(status: CheckoutError["status"], code: string) {
    super(code);
    this.status = status;
  }
}

export type Offer = { campaignId: Hex; item: string; termsHash: Hex; owner: Address };
export type Referral = { campaignId: Hex; code: string; referrer: Address };
type Write = { wallet: Address; key: string; operation: string; input: unknown };
type Wire<T> = T extends bigint ? string : T extends object ? { [K in keyof T]: Wire<T[K]> } : T;
const stringify = (value: unknown) =>
  JSON.stringify(value, (_, field) => (typeof field === "bigint" ? String(field) : field));

export function openCheckoutStore(path: string, chainId: number, contract: Address) {
  const db = new DatabaseSync(path);
  const scope = chainId + ":" + contract.toLowerCase();
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS campaigns (
      scope TEXT, id TEXT, item TEXT NOT NULL, terms_hash TEXT NOT NULL, owner TEXT NOT NULL,
      nonce TEXT NOT NULL, UNIQUE(scope, nonce), PRIMARY KEY(scope, id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS referrals (
      scope TEXT, code TEXT, campaign TEXT NOT NULL, referrer TEXT NOT NULL,
      PRIMARY KEY(scope, code), UNIQUE(scope, campaign, referrer),
      FOREIGN KEY(scope, campaign) REFERENCES campaigns(scope, id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS quotes (
      scope TEXT, id TEXT, code TEXT NOT NULL, buyer TEXT NOT NULL, nonce TEXT NOT NULL,
      PRIMARY KEY(scope, id), UNIQUE(scope, nonce),
      FOREIGN KEY(scope, code) REFERENCES referrals(scope, code)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS requests (
      scope TEXT, wallet TEXT, request_key TEXT, fingerprint TEXT NOT NULL, result TEXT NOT NULL,
      PRIMARY KEY(scope, wallet, request_key)
    ) STRICT;
  `);

  // Read before doing network work, then recheck under the write lock. Only the
  // winning request commits its record and the exact response returned to the caller.
  async function once<T extends object>(
    { wallet, key, operation, input }: Write,
    prepare: () => Promise<() => T>,
  ): Promise<Wire<T>> {
    const fingerprint = createHash("sha256")
      .update(stringify([operation, input]))
      .digest("hex");
    const args = [scope, wallet.toLowerCase(), key] as const;
    const previous = () => {
      const row = db
        .prepare(
          "SELECT fingerprint, result FROM requests WHERE scope=? AND wallet=? AND request_key=?",
        )
        .get(...args);
      if (!row) return;
      if (row.fingerprint !== fingerprint) throw new CheckoutError(409, "KEY_CONFLICT");
      return String(row.result);
    };
    const cached = previous();
    if (cached) return JSON.parse(cached);
    const save = await prepare();
    db.exec("BEGIN IMMEDIATE");
    try {
      let result = previous();
      if (!result) {
        result = stringify(save());
        db.prepare("INSERT INTO requests VALUES (?, ?, ?, ?, ?)").run(...args, fingerprint, result);
      }
      db.exec("COMMIT");
      return JSON.parse(result);
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function campaign(id: Hex) {
    const row = db
      .prepare(
        "SELECT id AS campaignId, item, terms_hash AS termsHash, owner FROM campaigns WHERE scope=? AND id=?",
      )
      .get(scope, id);
    if (!row) throw new CheckoutError(404, "CAMPAIGN_UNKNOWN");
    return row as Offer;
  }

  function referral(code: string) {
    const row = db
      .prepare(
        "SELECT campaign AS campaignId, code, referrer FROM referrals WHERE scope=? AND code=?",
      )
      .get(scope, code);
    if (!row) throw new CheckoutError(404, "LINK_UNKNOWN");
    return row as Referral;
  }

  return {
    once,
    campaign,
    referral,
    saveCampaign({ campaignId, item, termsHash, owner }: Offer, nonce: Hex) {
      db.prepare("INSERT INTO campaigns VALUES (?, ?, ?, ?, ?, ?)").run(
        scope,
        campaignId,
        item,
        termsHash,
        owner,
        nonce,
      );
    },
    enroll({ campaignId, code, referrer }: Referral): Referral {
      db.prepare(
        "INSERT INTO referrals VALUES (?, ?, ?, ?) ON CONFLICT(scope, campaign, referrer) DO NOTHING",
      ).run(scope, code, campaignId, referrer);
      const row = db
        .prepare("SELECT code FROM referrals WHERE scope=? AND campaign=? AND referrer=?")
        .get(scope, campaignId, referrer);
      return { campaignId, referrer, code: String(row!.code) };
    },
    saveQuote(id: Hex, code: string, buyer: Address, nonce: Hex) {
      db.prepare("INSERT INTO quotes VALUES (?, ?, ?, ?, ?)").run(scope, id, code, buyer, nonce);
    },
    close: () => db.close(),
  };
}
