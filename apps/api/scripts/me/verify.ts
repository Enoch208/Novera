import { readFile } from "node:fs/promises";
import { hubBlockOne, hubTransport, SettlementFailure } from "./network.ts";
import { verify } from "./proof.ts";

// Public evidence only. Never read .env.me, the API database, or wallet keys.
try {
  const evidence = JSON.parse(await readFile(new URL("./testnet.json", import.meta.url), "utf8"));
  const result = await verify(evidence, hubTransport(), hubBlockOne);
  if (process.argv.includes("--export")) {
    const { exportRun } = await import("./export.ts");
    await exportRun(result);
  }
  const { receipts, ...summary } = result;
  console.table(
    receipts.map((r) => ({
      order: r.status,
      events: r.timeline.length,
      withdrawals: r.credits.filter((c) => c.withdrawn).length,
    })),
  );
  console.log(JSON.stringify(summary, null, 2));
} catch (error) {
  if (error instanceof SettlementFailure) {
    console.error(error.message);
    process.exitCode = 1;
  } else {
    console.error(
      "Could not complete live verification.",
      error instanceof Error ? error.name : "",
    );
    process.exitCode = 2;
  }
}
