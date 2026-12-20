import { DatabaseSync } from "node:sqlite";
import type { Hex } from "viem";
import type { Mined } from "./project.ts";

export function ledgerStore(path: string, scope: string) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS chain_events(
      scope TEXT,tx TEXT,idx INTEGER,height INTEGER NOT NULL,event TEXT NOT NULL,
      PRIMARY KEY(scope,tx,idx),UNIQUE(scope,height,idx)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS checkpoints(
      scope TEXT PRIMARY KEY,height INTEGER NOT NULL,hash TEXT NOT NULL,revision INTEGER NOT NULL
    ) STRICT;`);
  function checkpoint() {
    const row = db.prepare("SELECT height,hash,revision FROM checkpoints WHERE scope=?").get(scope);
    return (
      row && {
        height: BigInt(String(row.height)),
        hash: row.hash as Hex,
        revision: Number(row.revision),
      }
    );
  }
  function before(height: bigint) {
    return db
      .prepare("SELECT event FROM chain_events WHERE scope=? AND height<? ORDER BY height,idx")
      .all(scope, height)
      .map((row) => {
        const log = JSON.parse(String(row.event)) as Omit<Mined, "blockNumber"> & {
          blockNumber: string;
        };
        return { ...log, blockNumber: BigInt(log.blockNumber) };
      });
  }
  function save(
    revision: number | undefined,
    from: bigint,
    logs: Mined[],
    height: bigint,
    hash: Hex,
  ) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (checkpoint()?.revision !== revision) throw new Error("LEDGER_CHANGED");
      db.prepare("DELETE FROM chain_events WHERE scope=? AND height>=?").run(scope, from);
      const insert = db.prepare("INSERT INTO chain_events VALUES(?,?,?,?,?)");
      for (const log of logs)
        insert.run(
          scope,
          log.transactionHash,
          log.logIndex,
          log.blockNumber,
          JSON.stringify({
            blockNumber: String(log.blockNumber),
            blockHash: log.blockHash,
            transactionHash: log.transactionHash,
            transactionIndex: log.transactionIndex,
            logIndex: log.logIndex,
            address: log.address,
            removed: false,
            data: log.data,
            topics: log.topics,
          }),
        );
      db.prepare("INSERT OR REPLACE INTO checkpoints VALUES(?,?,?,?)").run(
        scope,
        height,
        hash,
        (revision ?? 0) + 1,
      );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  return {
    checkpoint,
    before,
    save,
    close() {
      db.close();
    },
  };
}
