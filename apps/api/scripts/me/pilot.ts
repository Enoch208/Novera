import { DatabaseSync } from "node:sqlite";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { z } from "zod";
import { pilotInput, pilotReport } from "../../src/ledger/pilot.ts";
import { hubLedger } from "../../src/ledger/hub.ts";
import { recordedProof } from "./proof.ts";

const dir = new URL("../../evidence/", import.meta.url);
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
      { campaignIds: proof.campaigns.map((c) => c.campaignId), participants: [] },
      "wx",
    );
    process.stdout.write(
      "Created private pilot input and schema under apps/api/evidence. Add one row per participant.\n",
    );
  } else {
    const data = pilotInput.parse(JSON.parse(await readFile(input, "utf8")));
    const ledger = await hubLedger();
    const report = pilotReport(data, ledger, proof.orders, (publicId, order) => {
      const db = new DatabaseSync(new URL("../../checkout.sqlite", import.meta.url), {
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
      "Wrote apps/api/evidence/pilot-report.json. Review the observations before sharing.\n",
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
