import { DatabaseSync } from "node:sqlite";
import { checkoutAbi, settlementEvents } from "@novera/protocol";
import { encodeFunctionData, isAddressEqual, parseEventLogs, type Address, type Hex } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { check, head, type Client } from "./network.ts";
import { journal, submit } from "./submit.ts";

type Target = { orderId: Hex; status: string; pickup: { unlockAt: string } | null };
export function dueOrders(orders: Target[], timestamp: bigint) {
  return orders
    .filter((o) => o.status === "holding" && o.pickup && BigInt(o.pickup.unlockAt) <= timestamp)
    .map((o) => o.orderId);
}

type Settings = {
  client: Client;
  account: PrivateKeyAccount;
  contract: Address;
  path: string;
  maxGasPrice: bigint;
  checkpoint?: Hex;
};
export async function finalizeDue(settings: Settings, ids: Hex[]) {
  const { client, account, contract, path, maxGasPrice, checkpoint } = settings;
  const scope = account.address + ":" + contract;
  const db = new DatabaseSync(path);
  const state = journal(path, account, contract);
  try {
    db.exec(`PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS finalizations(
        scope TEXT,id TEXT,attempts INTEGER NOT NULL,next INTEGER NOT NULL,nonce INTEGER,hash TEXT,
        PRIMARY KEY(scope,id)
      ) STRICT;`);
    const result = { sent: 0, skipped: 0, deferred: 0, failed: 0 };
    // Each invocation has a hard broadcast cap. Retrying a lost response
    // uses the exact signed transaction stored for that wallet nonce.
    for (const id of new Set(ids)) {
      if (result.sent + result.failed >= 4) break;
      const block = await head(client, checkpoint);
      const [purchase] = await client.readContract({
        address: contract,
        abi: checkoutAbi,
        functionName: "order",
        args: [id],
        blockNumber: block.number,
      });
      if (purchase.status !== 2 || purchase.unlockAt > block.timestamp) {
        result.skipped++;
        continue;
      }
      const row = db.prepare("SELECT * FROM finalizations WHERE scope=? AND id=?").get(scope, id);
      if (
        row &&
        (row.hash || Number(row.attempts) >= 4 || BigInt(String(row.next)) > block.timestamp)
      ) {
        result.deferred++;
        continue;
      }
      const latest = await client.getTransactionCount({ address: account.address });
      const nonce = row?.nonce == null ? latest : Number(row.nonce);
      const attempts = Number(row?.attempts ?? 0);
      const reserved = db
        .prepare(
          `INSERT INTO finalizations VALUES(?,?,1,?,?,NULL)
        ON CONFLICT(scope,id) DO UPDATE SET attempts=attempts+1,next=excluded.next,nonce=excluded.nonce
        WHERE attempts=? AND hash IS NULL`,
        )
        .run(scope, id, block.timestamp + BigInt(30 * 2 ** attempts), nonce, attempts);
      if (!reserved.changes) {
        result.deferred++;
        continue;
      }
      try {
        const data = encodeFunctionData({ abi: checkoutAbi, functionName: "finalize", args: [id] });
        const receipt = await submit(
          client,
          account,
          state,
          nonce,
          { to: contract, data, value: 0n },
          maxGasPrice,
          checkpoint,
        );
        const events = parseEventLogs({
          abi: settlementEvents,
          eventName: "OrderResolved",
          logs: receipt.logs.filter((l) => isAddressEqual(l.address, contract) && !l.removed),
        });
        check(
          events.length === 1 &&
            events[0]?.args.orderId === id &&
            events[0].args.status === 6 &&
            events[0].args.actor === account.address,
          "FINALIZATION_MISMATCH",
        );
        db.prepare("UPDATE finalizations SET hash=? WHERE scope=? AND id=?").run(
          receipt.transactionHash,
          scope,
          id,
        );
        result.sent++;
      } catch {
        // No new nonce after an ambiguous send. A later run reconciles the
        // existing transaction first. Manual contract calls remain available.
        result.failed++;
        break;
      }
    }
    return result;
  } finally {
    db.close();
    state.close();
  }
}
