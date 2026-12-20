import { fileURLToPath } from "node:url";
import { checkExport } from "./archive.ts";
import { revision, evidenceDir } from "./export.ts";
import { SettlementFailure } from "./network.ts";

try {
  const directory = process.argv[2] ?? fileURLToPath(evidenceDir);
  process.stdout.write(JSON.stringify(await checkExport(directory, revision())) + "\n");
} catch (error) {
  const mismatch = error instanceof SettlementFailure || error instanceof SyntaxError;
  process.stderr.write(
    mismatch ? "Evidence does not match this revision.\n" : "Could not read all evidence files.\n",
  );
  process.exitCode = mismatch ? 1 : 2;
}
