import type { SettlementAction } from "@novera/protocol";
import type { Intent } from "./receipts.ts";
import { createHash, createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { Address, Hex } from "viem";

export class CheckoutError extends Error {
  readonly status: 403 | 404 | 409 | 503;

  constructor(status: CheckoutError["status"], code: string) {
    super(code);
    this.status = status;
  }
}

export type Offer = {
  campaignId: Hex;
  item: string;
  pickupNote?: string;
  termsHash: Hex;
  owner: Address;
};
export type Referral = { campaignId: Hex; code: string; referrer: Address };
type Write = { wallet: Address; key: string; operation: string; input: unknown };
type Wire<T> = T extends bigint ? string : T extends object ? { [K in keyof T]: Wire<T[K]> } : T;
const stringify = (value: unknown) =>
  JSON.stringify(value, (_, field: unknown) => (typeof field === "bigint" ? String(field) : field));

export function openCheckoutStore(path: string, chainId: number, contract: Address, meId = false) {
  const db = new DatabaseSync(path);
  const scope = String(chainId) + ":" + contract.toLowerCase() + (meId ? ":meId" : "");
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS campaigns (
      scope TEXT, id TEXT, item TEXT NOT NULL, terms_hash TEXT NOT NULL, owner TEXT NOT NULL,
      nonce TEXT NOT NULL, UNIQUE(scope, nonce), PRIMARY KEY(scope, id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS pickup_notes (
      scope TEXT, campaign TEXT, note TEXT NOT NULL, PRIMARY KEY(scope, campaign),
      FOREIGN KEY(scope, campaign) REFERENCES campaigns(scope, id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS referrals (
      scope TEXT, code TEXT, campaign TEXT NOT NULL, referrer TEXT NOT NULL,
      PRIMARY KEY(scope, code), UNIQUE(scope, campaign, referrer),
      FOREIGN KEY(scope, campaign) REFERENCES campaigns(scope, id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS pilot_salts (
      scope TEXT, campaign TEXT, salt BLOB NOT NULL, PRIMARY KEY(scope,campaign),
      FOREIGN KEY(scope,campaign) REFERENCES campaigns(scope,id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS pilot_activity (
      scope TEXT, campaign TEXT, visitor TEXT, event TEXT CHECK(event IN ('open','checkoutStarted')),
      height INTEGER NOT NULL, observedUtc TEXT NOT NULL,
      PRIMARY KEY(scope,campaign,visitor,event),
      FOREIGN KEY(scope,campaign) REFERENCES pilot_salts(scope,campaign)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS quotes (
      scope TEXT, id TEXT, code TEXT NOT NULL, buyer TEXT NOT NULL, nonce TEXT NOT NULL,
      PRIMARY KEY(scope, id), UNIQUE(scope, nonce),
      FOREIGN KEY(scope, code) REFERENCES referrals(scope, code)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS tag_keys (
      scope TEXT PRIMARY KEY, pin TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS identity_offers (
      scope TEXT,campaign TEXT,merchantScope TEXT NOT NULL,
      PRIMARY KEY(scope,campaign),FOREIGN KEY(scope,campaign) REFERENCES campaigns(scope,id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS identity_links (
      scope TEXT,referral TEXT,publicCode TEXT NOT NULL,binding TEXT NOT NULL,
      PRIMARY KEY(scope,referral),UNIQUE(scope,publicCode),
      FOREIGN KEY(scope,referral) REFERENCES referrals(scope,code)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS identity_quotes (
      scope TEXT,id TEXT,publicCode TEXT NOT NULL,PRIMARY KEY(scope,id),
      FOREIGN KEY(scope,id) REFERENCES quotes(scope,id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS intents (
      scope TEXT, id TEXT, wallet TEXT NOT NULL, operation TEXT NOT NULL,
      campaignId TEXT NOT NULL, value TEXT NOT NULL, dataHash TEXT NOT NULL,
      termsHash TEXT NOT NULL, fromBlock TEXT NOT NULL, PRIMARY KEY(scope,id),
      FOREIGN KEY(scope,campaignId) REFERENCES campaigns(scope,id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS wallet_attempts ON intents(scope,wallet);
    CREATE INDEX IF NOT EXISTS wallet_links ON referrals(scope,referrer);
    CREATE TABLE IF NOT EXISTS prepared_calls (
      scope TEXT, intent TEXT, data TEXT NOT NULL, deadline TEXT NOT NULL,
      PRIMARY KEY(scope,intent), FOREIGN KEY(scope,intent) REFERENCES intents(scope,id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS tracking (
      scope TEXT, trackingId TEXT, intent TEXT NOT NULL, hash TEXT NOT NULL,
      PRIMARY KEY(scope,trackingId), UNIQUE(scope,intent,hash),
      FOREIGN KEY(scope,intent) REFERENCES intents(scope,id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS intent_tracking ON tracking(scope,intent);
    CREATE TABLE IF NOT EXISTS action_tracking (
      scope TEXT,trackingId TEXT,wallet TEXT NOT NULL,operation TEXT NOT NULL,id TEXT NOT NULL,hash TEXT NOT NULL,
      PRIMARY KEY(scope,trackingId), UNIQUE(scope,wallet,operation,id,hash)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS wallet_actions ON action_tracking(scope,wallet);
    CREATE TABLE IF NOT EXISTS pickup_ready (
      scope TEXT, purchase TEXT, payment TEXT NOT NULL, readyAt TEXT NOT NULL,
      PRIMARY KEY(scope,purchase),FOREIGN KEY(scope,purchase) REFERENCES quotes(scope,id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS public_receipts (
      scope TEXT, purchase TEXT, publicId TEXT NOT NULL, payment TEXT NOT NULL, resolution TEXT NOT NULL,
      PRIMARY KEY(scope,purchase),UNIQUE(scope,publicId),FOREIGN KEY(scope,purchase) REFERENCES quotes(scope,id)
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
    prepare: () => Promise<() => T> | (() => T),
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
    if (cached) return JSON.parse(cached) as Wire<T>;
    const save = await prepare();
    db.exec("BEGIN IMMEDIATE");
    try {
      let result = previous();
      if (!result) {
        result = stringify(save());
        db.prepare("INSERT INTO requests VALUES (?, ?, ?, ?, ?)").run(...args, fingerprint, result);
      }
      db.exec("COMMIT");
      return JSON.parse(result) as Wire<T>;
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
    const pickup = db
      .prepare("SELECT note FROM pickup_notes WHERE scope=? AND campaign=?")
      .get(scope, id);
    return { ...(row as Offer), ...(pickup ? { pickupNote: String(pickup.note) } : {}) };
  }

  function identityLink(code: string) {
    const row = db
      .prepare("SELECT referral,binding FROM identity_links WHERE scope=? AND publicCode=?")
      .get(scope, code);
    if (!row) throw new CheckoutError(404, "LINK_UNKNOWN");
    return row as { referral: string; binding: Hex };
  }

  function referral(code: string) {
    const row = db
      .prepare(
        "SELECT campaign AS campaignId, code, referrer FROM referrals WHERE scope=? AND code=?",
      )
      .get(scope, meId ? identityLink(code).referral : code);
    if (!row) throw new CheckoutError(404, "LINK_UNKNOWN");
    return { ...(row as Referral), code };
  }

  return {
    once,
    campaign,
    referral,
    identityLink,
    // Each event is a voluntary observation, deduplicated across all links
    // to this offer. No wallet, identity record or referral code goes in the event.
    observe(id: Hex, wallet: Address, event: "open" | "checkoutStarted", height: bigint) {
      db.prepare("INSERT OR IGNORE INTO pilot_salts VALUES (?,?,randomblob(32))").run(scope, id);
      const salt = db
        .prepare("SELECT salt FROM pilot_salts WHERE scope=? AND campaign=?")
        .get(scope, id)?.salt;
      if (!(salt instanceof Uint8Array)) throw new CheckoutError(503, "ACTIVITY_UNAVAILABLE");
      const visitor = createHmac("sha256", salt).update(wallet.toLowerCase()).digest("hex");
      db.prepare(
        `INSERT INTO pilot_activity VALUES(?,?,?,?,?,?)
        ON CONFLICT(scope,campaign,visitor,event) DO NOTHING`,
      ).run(scope, id, visitor, event, height, new Date().toISOString());
    },
    activity(id: Hex, through: bigint) {
      // A recovered campaign has no local analytics history.
      if (!db.prepare("SELECT 1 FROM campaigns WHERE scope=? AND id=?").get(scope, id)) return null;
      // A checkout start also proves a visit when the open arrives late or
      // is lost. Count the same consenting wallet only once across both events.
      const row = db
        .prepare(
          `SELECT count(DISTINCT visitor) AS optInOpens,
        count(*) FILTER(WHERE event='checkoutStarted') AS optInStarts
        FROM pilot_activity WHERE scope=? AND campaign=? AND height<=?`,
        )
        .get(scope, id, through);
      if (!row) throw new CheckoutError(503, "ACTIVITY_UNAVAILABLE");
      return { optInOpens: Number(row.optInOpens), optInStarts: Number(row.optInStarts) };
    },
    verifyKey(pin: Hex) {
      db.prepare("INSERT OR IGNORE INTO tag_keys VALUES(?,?)").run(scope, pin);
      const row = db.prepare("SELECT pin FROM tag_keys WHERE scope=?").get(scope);
      if (row?.pin !== pin) throw new CheckoutError(503, "IDENTITY_KEY_MISMATCH");
    },
    merchantScope(id: Hex) {
      const row = db
        .prepare("SELECT merchantScope FROM identity_offers WHERE scope=? AND campaign=?")
        .get(scope, id);
      if (!row) throw new CheckoutError(503, "SETTLEMENT_MISMATCH");
      return row.merchantScope as Hex;
    },
    ready(id: Hex, payment: Hex) {
      const row = db
        .prepare("SELECT readyAt FROM pickup_ready WHERE scope=? AND purchase=? AND payment=?")
        .get(scope, id, payment);
      return row ? String(row.readyAt) : null;
    },
    markReady(id: Hex, payment: Hex, readyAt: string) {
      const row = db
        .prepare(
          `INSERT INTO pickup_ready VALUES(?,?,?,?) ON CONFLICT(scope,purchase)
        DO UPDATE SET readyAt=CASE WHEN payment=excluded.payment THEN readyAt ELSE excluded.readyAt END,
        payment=excluded.payment RETURNING readyAt`,
        )
        .get(scope, id, payment, readyAt);
      if (!row) throw new CheckoutError(503, "CHECKOUT_UNAVAILABLE");
      return { readyAt: String(row.readyAt) };
    },
    publish(id: Hex, publicId: string, payment: Hex, resolution: Hex) {
      const row = db
        .prepare(
          `INSERT INTO public_receipts VALUES(?,?,?,?,?) ON CONFLICT(scope,purchase)
        DO UPDATE SET publicId=CASE WHEN payment=excluded.payment AND resolution=excluded.resolution THEN publicId ELSE excluded.publicId END,
        payment=excluded.payment,resolution=excluded.resolution RETURNING publicId`,
        )
        .get(scope, id, publicId, payment, resolution);
      if (!row) throw new CheckoutError(503, "CHECKOUT_UNAVAILABLE");
      return { publicId: String(row.publicId) };
    },
    revoke(id: Hex) {
      db.prepare("DELETE FROM public_receipts WHERE scope=? AND purchase=?").run(scope, id);
      return { published: false };
    },
    receiptLink(purchase: Hex, payment: Hex, resolution: Hex) {
      const row = db
        .prepare(
          "SELECT publicId FROM public_receipts WHERE scope=? AND purchase=? AND payment=? AND resolution=?",
        )
        .get(scope, purchase, payment, resolution);
      return row ? String(row.publicId) : null;
    },
    published(publicId: string) {
      const row = db
        .prepare(
          `SELECT r.purchase,q.buyer,r.payment,r.resolution FROM public_receipts r
        JOIN quotes q ON q.scope=r.scope AND q.id=r.purchase WHERE r.scope=? AND publicId=?`,
        )
        .get(scope, publicId);
      if (!row) throw new CheckoutError(404, "PROOF_UNKNOWN");
      return row as { purchase: Hex; buyer: Address; payment: Hex; resolution: Hex };
    },
    saveIntent(i: Intent, blockNumber: bigint, data: Hex, deadline: bigint) {
      db.prepare("INSERT INTO intents VALUES(?,?,?,?,?,?,?,?,?)").run(
        scope,
        i.id,
        i.wallet,
        i.operation,
        i.campaignId,
        i.value,
        i.dataHash,
        i.termsHash,
        String(blockNumber),
      );
      db.prepare("INSERT INTO prepared_calls VALUES(?,?,?,?)").run(
        scope,
        i.id,
        data,
        String(deadline),
      );
    },
    // A signed permit or submitted hash is only an attempt. The wallet can
    // recover it during an RPC outage without promoting it to a confirmed sale.
    attempts(wallet: Address, before?: Hex, operation?: Intent["operation"]) {
      const rows = db
        .prepare(
          `SELECT i.id,i.operation,i.campaignId,i.value,c.item,p.deadline,t.trackingId,t.hash
        FROM intents i JOIN campaigns c ON c.scope=i.scope AND c.id=i.campaignId
        LEFT JOIN prepared_calls p ON p.scope=i.scope AND p.intent=i.id
        LEFT JOIN tracking t ON t.rowid=(SELECT max(rowid) FROM tracking WHERE scope=i.scope AND intent=i.id)
        WHERE i.scope=? AND i.wallet=? AND (? IS NULL OR i.operation=?)
        AND (? IS NULL OR i.rowid < (SELECT rowid FROM intents WHERE scope=i.scope
          AND wallet=i.wallet AND id=? AND (? IS NULL OR operation=?)))
        ORDER BY i.rowid DESC LIMIT 26`,
        )
        .all(
          scope,
          wallet,
          operation ?? null,
          operation ?? null,
          before ?? null,
          before ?? null,
          operation ?? null,
          operation ?? null,
        );
      const items = rows.slice(0, 25).map((row) => ({
        id: row.id as Hex,
        operation: row.operation as Intent["operation"],
        campaignId: row.campaignId as Hex,
        item: String(row.item),
        value: String(row.value),
        deadline: row.deadline === null ? null : String(row.deadline),
        submission: row.trackingId
          ? { trackingId: row.trackingId as Hex, hash: row.hash as Hex }
          : null,
      }));
      return { items, next: rows.length > 25 ? (items.at(-1)?.id ?? null) : null };
    },
    links(wallet: Address, before?: Hex) {
      const rows = db
        .prepare(
          `SELECT r.campaign,c.item,r.code,l.publicCode
        FROM referrals r JOIN campaigns c ON c.scope=r.scope AND c.id=r.campaign
        LEFT JOIN identity_links l ON l.scope=r.scope AND l.referral=r.code
        WHERE r.scope=? AND r.referrer=? AND (? IS NULL OR r.rowid <
          (SELECT rowid FROM referrals WHERE scope=r.scope AND referrer=r.referrer AND campaign=?))
        ORDER BY r.rowid DESC LIMIT 26`,
        )
        .all(scope, wallet, before ?? null, before ?? null);
      const items = rows.slice(0, 25).map((row) => {
        const code = meId ? row.publicCode : row.code;
        if (typeof code !== "string") throw new CheckoutError(503, "LINK_UNAVAILABLE");
        return { campaignId: row.campaign as Hex, item: String(row.item), code };
      });
      return { items, next: rows.length > 25 ? (items.at(-1)?.campaignId ?? null) : null };
    },
    prepared(id: Hex) {
      const row = db
        .prepare("SELECT data,deadline FROM prepared_calls WHERE scope=? AND intent=?")
        .get(scope, id);
      if (!row) throw new CheckoutError(409, "PERMIT_UNAVAILABLE");
      if (db.prepare("SELECT 1 FROM tracking WHERE scope=? AND intent=? LIMIT 1").get(scope, id))
        throw new CheckoutError(409, "CHECK_SUBMITTED_TRANSACTION");
      return { data: row.data as Hex, deadline: BigInt(String(row.deadline)) };
    },
    intent(id: Hex, wallet: Address, operation: Intent["operation"]) {
      const row = db
        .prepare("SELECT * FROM intents WHERE scope=? AND id=? AND wallet=? AND operation=?")
        .get(scope, id, wallet, operation);
      if (!row) throw new CheckoutError(404, "INTENT_UNKNOWN");
      return row as Intent & { fromBlock: string };
    },
    latestSubmission(intentId: Hex) {
      const row = db
        .prepare("SELECT hash FROM tracking WHERE scope=? AND intent=? ORDER BY rowid DESC LIMIT 1")
        .get(scope, intentId);
      return row?.hash as Hex | undefined;
    },
    track(id: Hex, hash: Hex, trackingId: Hex) {
      db.prepare(
        "INSERT INTO tracking VALUES(?,?,?,?) ON CONFLICT(scope,intent,hash) DO NOTHING",
      ).run(scope, trackingId, id, hash);
      const row = db
        .prepare("SELECT trackingId FROM tracking WHERE scope=? AND intent=? AND hash=?")
        .get(scope, id, hash);
      if (!row) throw new CheckoutError(503, "CHECKOUT_UNAVAILABLE");
      return { trackingId: row.trackingId as Hex };
    },
    trackAction(wallet: Address, operation: SettlementAction, id: Hex, hash: Hex, trackingId: Hex) {
      db.prepare(
        `INSERT INTO action_tracking VALUES(?,?,?,?,?,?)
        ON CONFLICT(scope,wallet,operation,id,hash) DO NOTHING`,
      ).run(scope, trackingId, wallet, operation, id, hash);
      const row = db
        .prepare(
          "SELECT trackingId FROM action_tracking WHERE scope=? AND wallet=? AND operation=? AND id=? AND hash=?",
        )
        .get(scope, wallet, operation, id, hash);
      if (!row) throw new CheckoutError(503, "CHECKOUT_UNAVAILABLE");
      return { trackingId: row.trackingId as Hex };
    },
    actions(wallet: Address, before?: Hex) {
      const rows = db
        .prepare(
          `SELECT trackingId,operation,id,hash FROM action_tracking a
        WHERE scope=? AND wallet=? AND (? IS NULL OR a.rowid <
          (SELECT rowid FROM action_tracking WHERE scope=a.scope AND wallet=a.wallet AND trackingId=?))
        ORDER BY a.rowid DESC LIMIT 26`,
        )
        .all(scope, wallet, before ?? null, before ?? null);
      const items = rows.slice(0, 25) as {
        trackingId: Hex;
        operation: SettlementAction;
        id: Hex;
        hash: Hex;
      }[];
      return { items, next: rows.length > 25 ? (items.at(-1)?.trackingId ?? null) : null };
    },
    trackedAction(trackingId: Hex, wallet: Address) {
      return db
        .prepare(
          "SELECT operation,id,hash FROM action_tracking WHERE scope=? AND trackingId=? AND wallet=?",
        )
        .get(scope, trackingId, wallet) as
        { operation: SettlementAction; id: Hex; hash: Hex } | undefined;
    },
    tracked(trackingId: Hex, wallet: Address) {
      const row = db
        .prepare(
          "SELECT i.*,t.hash FROM tracking t JOIN intents i ON t.scope=i.scope AND t.intent=i.id WHERE t.scope=? AND t.trackingId=? AND i.wallet=?",
        )
        .get(scope, trackingId, wallet);
      if (!row) throw new CheckoutError(404, "TRANSACTION_UNKNOWN");
      return row as Intent & { hash: Hex; fromBlock: string };
    },
    purchase(id: Hex, wallet: Address) {
      const row = db
        .prepare(
          `SELECT p.*,coalesce(i.publicCode,q.code) AS code,r.referrer,f.wallet AS seller,f.fromBlock AS fundingBlock
        FROM quotes q JOIN referrals r ON r.scope=q.scope AND r.code=q.code
        LEFT JOIN identity_quotes i ON q.scope=i.scope AND q.id=i.id
        JOIN intents p ON p.scope=q.scope AND p.id=q.id AND p.operation='pay'
        JOIN intents f ON f.scope=q.scope AND f.id=r.campaign AND f.operation='fund'
        WHERE q.scope=? AND q.id=? AND ? IN (q.buyer,r.referrer,f.wallet)`,
        )
        .get(scope, id, wallet);
      if (!row) throw new CheckoutError(404, "ORDER_UNKNOWN");
      return row as Intent & {
        code: string;
        referrer: Address;
        seller: Address;
        fundingBlock: string;
        fromBlock: string;
      };
    },
    saveCampaign(
      { campaignId, item, pickupNote, termsHash, owner }: Offer,
      nonce: Hex,
      merchantScope?: Hex,
    ) {
      db.prepare("INSERT INTO campaigns VALUES (?, ?, ?, ?, ?, ?)").run(
        scope,
        campaignId,
        item,
        termsHash,
        owner,
        nonce,
      );
      if (merchantScope)
        db.prepare("INSERT INTO identity_offers VALUES(?,?,?)").run(
          scope,
          campaignId,
          merchantScope,
        );
      if (pickupNote)
        db.prepare("INSERT INTO pickup_notes VALUES (?, ?, ?)").run(scope, campaignId, pickupNote);
    },
    enrollmentCode(campaignId: Hex, referrer: Address) {
      const current = db
        .prepare(
          `SELECT r.code,l.publicCode FROM referrals r LEFT JOIN identity_links l
           ON l.scope=r.scope AND l.referral=r.code
         WHERE r.scope=? AND r.campaign=? AND r.referrer=?`,
        )
        .get(scope, campaignId, referrer);
      const value = meId ? current?.publicCode : current?.code;
      return typeof value === "string" ? value : null;
    },
    enroll(
      { campaignId, code, referrer }: Referral,
      binding?: Hex,
      previousCode: string | null = null,
    ): Referral {
      db.prepare(
        "INSERT INTO referrals VALUES (?, ?, ?, ?) ON CONFLICT(scope, campaign, referrer) DO NOTHING",
      ).run(scope, code, campaignId, referrer);
      const row = db
        .prepare("SELECT code FROM referrals WHERE scope=? AND campaign=? AND referrer=?")
        .get(scope, campaignId, referrer);
      if (!row) throw new CheckoutError(503, "CHECKOUT_UNAVAILABLE");
      if (meId) {
        if (!binding) throw new CheckoutError(503, "ME_ID_UNAVAILABLE");
        // Keep the original quote commitment intact for receipt recovery. A
        // newly verified binding receives a different public link. Never
        // let a slower lookup replace a different enrollment that just won.
        const current = db
          .prepare(
            `INSERT INTO identity_links VALUES(?,?,?,?)
          ON CONFLICT(scope,referral) DO UPDATE SET
          publicCode=CASE WHEN binding=excluded.binding THEN publicCode ELSE excluded.publicCode END,
          binding=excluded.binding WHERE binding=excluded.binding OR publicCode=? RETURNING publicCode`,
          )
          .get(scope, String(row.code), code, binding, previousCode);
        if (!current) throw new CheckoutError(409, "ENROLLMENT_CHANGED");
        return { campaignId, referrer, code: String(current.publicCode) };
      }
      return { campaignId, referrer, code: String(row.code) };
    },
    saveQuote(id: Hex, code: string, buyer: Address, nonce: Hex) {
      db.prepare("INSERT INTO quotes VALUES (?, ?, ?, ?, ?)").run(
        scope,
        id,
        meId ? identityLink(code).referral : code,
        buyer,
        nonce,
      );
      if (meId) db.prepare("INSERT INTO identity_quotes VALUES(?,?,?)").run(scope, id, code);
    },
    close() {
      db.close();
    },
  };
}
