import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import { hubBlockOne, hubTransport, chainId } from "../../scripts/me/network.ts";
import { abiHash } from "../../scripts/me/proof.ts";
import { invariant } from "./project.ts";
import { reconcile } from "./sync.ts";

export async function hubLedger(mode: "sync" | "rebuild" | "compare" = "sync") {
  const evidence = JSON.parse(
    await readFile(new URL("../../scripts/me/testnet.json", import.meta.url), "utf8"),
  );
  const [deploy] = evidence.transactions;
  invariant(
    evidence.chainId === chainId &&
      evidence.mode === "wallet" &&
      evidence.abiHash === abiHash &&
      deploy.step === "deploy",
  );
  return reconcile(
    {
      pin: {
        contract: evidence.contract,
        codeHash: evidence.codeHash,
        signer: evidence.signer,
        deployment: deploy.hash,
        deploymentBlock: deploy.block,
      },
      transport: hubTransport(),
      checkpoint: hubBlockOne,
      path: fileURLToPath(new URL("../../ledger.sqlite", import.meta.url)),
    },
    mode,
  );
}
