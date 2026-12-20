import { matchHistory, replayPath, testnetExplorer } from "./history.ts";
import { hubBlockOne, hubTransport, SettlementFailure } from "./network.ts";
import { recordedProof, verify } from "./proof.ts";

// Public evidence only. Never read .env.me, the API database, or wallet keys.
try {
  const proof = recordedProof();
  const result = await verify(proof, hubTransport(), hubBlockOne);
  matchHistory(proof, result);
  if (process.argv.includes("--export")) {
    const { exportRun } = await import("./export.ts");
    await exportRun(result);
  }
  const { receipts, ...summary } = result;
  const rows = receipts.map((r) =>
    [r.status, r.timeline.length, r.credits.filter((c) => c.withdrawn).length].join("\t"),
  );
  const port = process.env.PORT ?? "8740";
  const local =
    /^[1-9]\d{0,4}$/.test(port) && Number(port) <= 65535 ? "http://127.0.0.1:" + port : "";
  process.stdout.write(
    [
      "Check\tResult",
      "Chain and contract\tverified",
      "Calls, receipts and event order\tverified",
      "Campaign balances\t" + result.historicalState,
      "Network fees\t" + (result.gasDebits ? "verified" : "unavailable"),
      "Order\tEvents\tWithdrawals",
      ...rows,
      "Explorer\t" + testnetExplorer,
      "Step\tBlock\tHistorical evidence (local API)",
      ...proof.transactions.map(({ step, block, hash }) =>
        [step, block, local + replayPath(hash)].join("\t"),
      ),
      JSON.stringify(summary, null, 2),
      "",
    ].join("\n"),
  );
  if (result.historicalState !== "archive") {
    process.stderr.write(
      "Historical state was pruned. Only the reconstructed run and current state were checked.\n",
    );
    process.exitCode = 2;
  }
} catch (error) {
  if (
    error instanceof SettlementFailure ||
    (error instanceof Error && error.message === "LEDGER_MISMATCH")
  ) {
    process.stderr.write(error.message + "\n");
    process.exitCode = 1;
  } else {
    process.stderr.write("Could not complete live verification.\n");
    process.exitCode = 2;
  }
}
