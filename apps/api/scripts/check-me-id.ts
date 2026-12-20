import { probeIdentity } from "./me/identity.ts";
try {
  const result = await probeIdentity();
  process.stdout.write(JSON.stringify(result) + "\n");
  if (result.status !== "missing") process.exitCode = 2;
} catch {
  process.stderr.write("Could not complete Hub identity verification.\n");
  process.exitCode = 2;
}
