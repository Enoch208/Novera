import { stateFile } from "../../src/state.ts";
import rehearsal from "./browser-history.json" with { type: "json" };
import { DatabaseSync } from "node:sqlite";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { z } from "zod";
import { pilotInput, pilotReport } from "../../src/ledger/pilot.ts";
import { hubLedger } from "../../src/ledger/hub.ts";
import { recordedProof } from "./proof.ts";

import { publicLedger, publicHistory } from "./public-ledger.ts";

const hosted = process.argv.includes("--public");
const dir = new URL(hosted ? "../../evidence/public/" : "../../evidence/", import.meta.url);
const input = new URL("pilot-input.json", dir);
const proof = recordedProof();
const save = (name: string, data: unknown, flag = "w") =>
  writeFile(new URL(name, dir), JSON.stringify(data, null, 2) + "\n", { flag, mode: 0o600 });
process.umask(0o077);
try {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (process.argv.includes("--init")) {
    await save("pilot-schema.json", z.toJSONSchema(pilotInput));
    await save(
      "pilot-input.json",
      {
        campaignIds: (hosted ? (await publicLedger()).campaigns : proof.campaigns).map(
          (c) => c.campaignId,
        ),
        participants: [],
      },
      "wx",
    );
    process.stdout.write(
      "Created private pilot input and schema in the evidence directory. Add one row per participant.\n",
    );
  } else {
    const data = pilotInput.parse(JSON.parse(await readFile(input, "utf8")));
    const ledger = hosted ? await publicLedger() : await hubLedger();
    const internalHashes = new Set(
      [...rehearsal.transactions, ...publicHistory.transactions].map((t) => t.hash),
    );
    const internal = ledger.receipts
      .filter((r) => internalHashes.has(r.payment.transaction))
      .map((r) => r.orderId);
    const report = pilotReport(data, ledger, [...proof.orders, ...internal], (publicId, order) => {
      if (hosted) return false; // Local receipt shares cannot be verified for another service.
      const db = new DatabaseSync(stateFile("checkout.sqlite"), {
        readOnly: true,
      });
      try {
        const row = db
          .prepare(
            "SELECT payment,resolution FROM public_receipts WHERE scope=? AND publicId=? AND purchase=?",
          )
          .get(
            String(ledger.chainId) + ":" + ledger.contract.toLowerCase(),
            publicId,
            order.orderId,
          );
        return (
          row?.payment === order.payment.transaction &&
          row.resolution === order.resolution?.transaction
        );
      } finally {
        db.close();
      }
    });
    await save("pilot-report.json", report);
    process.stdout.write(
      "Wrote pilot-report.json in the evidence directory. Review the observations before sharing.\n",
    );
  }
} catch (error) {
  const reason =
    error instanceof z.ZodError
      ? "Invalid pilot input. Check the private schema."
      : error instanceof Error && "code" in error && error.code === "EEXIST"
        ? "Pilot input already exists. Preserved the original file."
        : "Pilot export failed. Check consent, offer and receipt references, and Hub availability.";
  process.stderr.write(reason + "\n");
  process.exitCode = 1;
}
