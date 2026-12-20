import { mkdtemp, rm, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { it, expect } from "vitest";
import { checkExport, historicalRun } from "../scripts/me/archive.ts";
import { exportFiles } from "../scripts/me/export.ts";
import { recordedHistory } from "../scripts/me/history.ts";

const commit = "a".repeat(40);
const h = recordedHistory();
const sample = {
  currentBlock: String(BigInt(h.endBlock) + 2n),
  currentBalanceEvm: "180000000000",
  gasDebits: ["70000000000", "60000000000", "10000000000"],
  historicalState: "archive",
};
it("checks all release files against this revision without asserting live verification", async () => {
  const directory = await mkdtemp(join(tmpdir(), "novera-evidence-"));
  const files = exportFiles(historicalRun(sample), commit, h.endedUtc);
  const write = (name: string, value: string) => writeFile(join(directory, name), value);
  try {
    for (const [name, data] of files) await write(name, data);
    expect(await checkExport(directory, commit)).toMatchObject({
      integrity: "matched",
      liveVerification: "not_run",
      files: 5,
      transactions: 14,
    });
    await expect(checkExport(directory, "b".repeat(40))).rejects.toThrow("EXPORT_MISMATCH");
    for (const [name, data] of files) {
      await write(name, data + " ");
      await expect(checkExport(directory, commit)).rejects.toThrow("EXPORT_MISMATCH");
      await write(name, data);
    }
    const csv = files.find(([name]) => name === "metrics.csv");
    const manifest = files.find(([name]) => name === "manifest.json");
    if (!csv || !manifest) throw Error("Missing fixture");
    const modified = csv[1] + "private";
    const digest = (text: string) => createHash("sha256").update(text).digest("hex");
    await write(csv[0], modified);
    await write(manifest[0], manifest[1].replace(digest(csv[1]), digest(modified)));
    await expect(checkExport(directory, commit)).rejects.toThrow("EXPORT_MISMATCH");
    await write(manifest[0], manifest[1]);
    await rm(join(directory, csv[0]));
    await expect(checkExport(directory, commit)).rejects.toThrow();
    await write("copy", csv[1]);
    await symlink("copy", join(directory, csv[0]));
    await expect(checkExport(directory, commit)).rejects.toThrow();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("keeps unavailable gas and reconstructed history distinct", () => {
  expect(() => historicalRun({ ...sample, gasDebits: null })).toThrow("WRONG_HUB_FEE");
  expect(() => historicalRun({ ...sample, currentBlock: h.deploymentBlock })).toThrow(
    "INVALID_OBSERVATION",
  );
  expect(
    historicalRun({ ...sample, historicalState: "reconstructed", gasDebits: null }).gasDebits,
  ).toBeNull();
});
