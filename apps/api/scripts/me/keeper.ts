import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { hubBlockOne, hubTransport, safeError } from "./network.ts";
import { keeperAccount, keeperDeployment, runKeeper } from "./finalization.ts";

async function tick(send: boolean) {
  const result = await runKeeper({
    target: keeperDeployment(process.env),
    transport: hubTransport(),
    checkpoint: hubBlockOne,
    maxGasPrice: 25n,
    ledgerPath: fileURLToPath(new URL("../../keeper-ledger.sqlite", import.meta.url)),
    journalPath: fileURLToPath(new URL("../../keeper.sqlite", import.meta.url)),
    account: send ? keeperAccount(process.env) : undefined,
  });
  process.stdout.write(JSON.stringify(result) + "\n");
  if ("failed" in result && result.failed) throw Error("Finalization deferred");
}
process.umask(0o077);
const send = process.argv.includes("--send");
const watch = process.argv.includes("--watch");
let delay = 30_000;
do {
  try {
    await tick(send);
    delay = 30_000;
  } catch (error) {
    safeError(error);
    if (!watch) break;
    delay = Math.min(delay * 2, 300_000);
  }
  if (watch) await wait(delay);
} while (watch);
