import { checkoutAbi } from "@novera/protocol";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { isHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hubLedger } from "../../src/ledger/hub.ts";
import { check, connect, hubBlockOne, hubTransport, safeError } from "./network.ts";
import { dueOrders, finalizeDue } from "./jobs.ts";

async function tick(send: boolean) {
  const ledger = await hubLedger();
  const ids = dueOrders(ledger.receipts, ledger.timestamp);
  const report = { height: String(ledger.height), mature: ids.length, broadcastEnabled: send };
  if (!send) {
    process.stdout.write(JSON.stringify(report) + "\n");
    return;
  }
  const key = process.env.NOVERA_TESTNET_KEEPER_KEY;
  check(isHex(key) && key.length === 66, "SEPARATE_KEEPER_KEY_REQUIRED");
  const account = privateKeyToAccount(key);
  const client = connect(hubTransport());
  const authority = await client.readContract({
    address: ledger.contract,
    abi: checkoutAbi,
    functionName: "PERMIT_SIGNER",
  });
  check(
    account.address !== authority &&
      !ledger.campaigns.some((c) => c.owner === account.address) &&
      !ledger.receipts.some((r) => r.referrer === account.address || r.buyer === account.address),
    "SEPARATE_KEEPER_KEY_REQUIRED",
  );
  const result = await finalizeDue(
    {
      client,
      account,
      checkpoint: hubBlockOne,
      maxGasPrice: 25n,
      contract: ledger.contract,
      path: fileURLToPath(new URL("../../keeper.sqlite", import.meta.url)),
    },
    ids,
  );
  process.stdout.write(JSON.stringify({ ...report, ...result }) + "\n");
  if (result.failed) throw Error("Finalization deferred");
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
