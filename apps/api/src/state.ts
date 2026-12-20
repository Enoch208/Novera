import { fileURLToPath } from "node:url";
import { join, isAbsolute } from "node:path";

export function stateFile(name: "checkout.sqlite" | "ledger.sqlite") {
  const directory = process.env.NOVERA_DATA_DIR;
  if (!directory) return fileURLToPath(new URL("../" + name, import.meta.url));
  if (!isAbsolute(directory))
    throw new RangeError("Set an absolute path to the persistent data directory.");
  return join(directory, name);
}
