import { hubFeeReserve } from "@novera/protocol";
import { DatabaseSync } from "node:sqlite";
import { TransactionReceiptNotFoundError, keccak256, type Hex, type Address } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { chainId, check, head, type Client } from "./network.ts";

type Call = { to?: Address; data: Hex; value: bigint };
type Entry = { gas: string; price: string; nonce: number; hash: Hex; proposal: string };

// Only public transaction parameters go into the journal. Reconstruct the same
// signed bytes after a timeout, even if the remote node accepted the first send.
export function journal(path: string, owner: PrivateKeyAccount, signer: Address) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS runs(owner TEXT PRIMARY KEY, signer TEXT, expiry TEXT) STRICT;
    CREATE TABLE IF NOT EXISTS broadcasts(
      owner TEXT, step INTEGER, gas TEXT, price TEXT, nonce INTEGER, hash TEXT, proposal TEXT,
      PRIMARY KEY(owner, step), UNIQUE(owner, nonce)
    ) STRICT;
  `);
  return {
    expiry(timestamp: bigint) {
      db.prepare("INSERT OR IGNORE INTO runs VALUES(?,?,?)").run(
        owner.address,
        signer,
        String(timestamp + 86400n),
      );
      const run = db.prepare("SELECT * FROM runs WHERE owner=?").get(owner.address);
      check(run, "MISSING_RUN");
      check(run.signer === signer, "SIGNER_CHANGED");
      return String(run.expiry);
    },
    find(step: number) {
      return db
        .prepare("SELECT * FROM broadcasts WHERE owner=? AND step=?")
        .get(owner.address, step) as Entry | undefined;
    },
    save(step: number, entry: Entry) {
      db.prepare("INSERT INTO broadcasts VALUES(?,?,?,?,?,?,?)").run(
        owner.address,
        step,
        entry.gas,
        entry.price,
        entry.nonce,
        entry.hash,
        entry.proposal,
      );
    },
    close() {
      db.close();
    },
  };
}

export async function submit(
  client: Client,
  owner: PrivateKeyAccount,
  state: ReturnType<typeof journal>,
  step: number,
  call: Call,
  maxGasPrice: bigint,
  checkpoint?: Hex,
  proposal = "",
) {
  const existing = state.find(step);
  const block = await head(client, checkpoint);
  const address = owner.address;
  const [gas, gasPrice, nonce] = existing
    ? ([BigInt(existing.gas), BigInt(existing.price), existing.nonce] as const)
    : await Promise.all([
        client.estimateGas({ account: address, ...call }).then((n) => (n * 12n + 9n) / 10n),
        client.getGasPrice(),
        client.getTransactionCount({ address, blockTag: "pending" }),
      ]);
  check(nonce === step, "UNEXPECTED_WALLET_NONCE");
  check(
    gasPrice > 0n &&
      gasPrice <= maxGasPrice &&
      gas <= (call.to === undefined ? 4_000_000n : 600_000n),
    "GAS_LIMIT_EXCEEDED",
  );
  const serializedTransaction = await owner.signTransaction({
    chainId,
    type: "legacy",
    gasPrice,
    gas,
    nonce,
    ...call,
  });
  const hash = keccak256(serializedTransaction);
  check(!existing || existing.hash === hash, "TRANSACTION_CHANGED");
  let receipt = await client.getTransactionReceipt({ hash }).catch((error: unknown) => {
    if (!(error instanceof TransactionReceiptNotFoundError)) throw error;
  });
  if (!receipt) {
    if (proposal) {
      const { permit } = JSON.parse(proposal) as { permit: { deadline: string } };
      check(BigInt(permit.deadline) > block.timestamp, "PERMIT_EXPIRED");
    }
    const balance = await client.getBalance({ address });
    check(balance >= call.value + hubFeeReserve(gas, gasPrice), "INSUFFICIENT_TEST_FUNDS");
    if (!existing)
      state.save(step, { hash, nonce, gas: String(gas), price: String(gasPrice), proposal });
    const pending = await client.getTransactionCount({ address, blockTag: "pending" });
    if (pending === nonce) {
      check(
        (await client.sendRawTransaction({ serializedTransaction })) === hash,
        "BROADCAST_HASH_MISMATCH",
      );
    }
    receipt = await client.waitForTransactionReceipt({
      hash,
      timeout: 90_000,
      checkReplacement: false,
    });
  }
  check(receipt.transactionHash === hash && receipt.status === "success", "TRANSACTION_REVERTED");
  check(
    (await client.getBlock({ blockNumber: receipt.blockNumber })).hash === receipt.blockHash,
    "RECEIPT_REORG",
  );
  return receipt;
}
