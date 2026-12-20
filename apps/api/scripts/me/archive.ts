import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { evmUnitsPerUmec } from "@novera/protocol";
import { recordedHistory } from "./history.ts";
import { exportFiles } from "./export.ts";
import { check } from "./network.ts";

// The last observed balance can change after a release. Only these fields
// and the export time come from the bundle. They are not a live balance check.
const observed = z.object({
  currentBlock: z.string().regex(/^[1-9]\d{0,18}$/),
  currentBalanceEvm: z.string().regex(/^(0|[1-9]\d{0,77})$/),
  historicalState: z.enum(["archive", "reconstructed"]),
  gasDebits: z.array(z.string()).length(3).nullable(),
});
const metadata = z.object({ verifiedUtc: z.iso.datetime({ precision: 3 }) });

export function historicalRun(data: unknown) {
  const h = recordedHistory();
  const current = observed.safeParse(data);
  check(current.success, "INVALID_OBSERVATION");
  const { currentBlock, currentBalanceEvm, historicalState, gasDebits } = current.data;
  check(BigInt(currentBlock) > BigInt(h.endBlock), "INVALID_OBSERVATION");
  const fees = [7n, 6n, 1n].map((v) => String(v * evmUnitsPerUmec));
  check(
    gasDebits ? gasDebits.every((v, i) => v === fees[i]) : historicalState === "reconstructed",
    "WRONG_HUB_FEE",
  );
  return {
    chainId: h.chainId,
    contract: h.contract,
    verifiedTransactions: h.transactions.length,
    transactionTimes: h.transactions.map((t) => t.timestampUtc),
    endBlock: h.endBlock,
    availableUmec: h.availableUmec,
    orders: h.receipts.map((r) => r.status),
    receipts: h.receipts,
    withdrawalsUmec: h.withdrawalsUmec,
    historicalState,
    gasDebits,
    heldUmec: h.heldUmec,
    currentBlock,
    currentBalanceEvm,
  };
}

async function load(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    check(stat.isFile() && stat.size <= 1024 * 1024, "INVALID_EXPORT_FILE");
    return await file.readFile("utf8");
  } finally {
    await file.close();
  }
}

// Never open a path supplied by the manifest. Rebuild all outputs and digests
// from this checkout so replacing both a file and its hash cannot change history.
export async function checkExport(directory: string, commit: string) {
  const manifest = await load(join(directory, "manifest.json"));
  const receipts = await load(join(directory, "receipts.json"));
  const info = metadata.safeParse(JSON.parse(manifest));
  check(info.success, "INVALID_EXPORT_METADATA");
  const data = historicalRun(JSON.parse(receipts));
  const files = exportFiles(data, commit, info.data.verifiedUtc);
  for (const [name, expected] of files) {
    const actual =
      name === "manifest.json"
        ? manifest
        : name === "receipts.json"
          ? receipts
          : await load(join(directory, name));
    check(actual === expected, "EXPORT_MISMATCH");
  }
  return {
    status: "historical",
    integrity: "matched",
    liveVerification: "not_run",
    verify: "pnpm verify:me",
    commit,
    files: files.length,
    transactions: data.verifiedTransactions,
  };
}
