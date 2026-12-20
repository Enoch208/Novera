import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { isHash, zeroHash, type Address, type Transport } from "viem";
import { hubBlockOne, hubTransport, chainId } from "../../scripts/me/network.ts";
import { abiHash } from "../../scripts/me/proof.ts";
import { invariant } from "./project.ts";
import { reconcile, type Pin } from "./sync.ts";

function recordedDeployment(): Pin {
  const evidence = JSON.parse(
    readFileSync(new URL("../../scripts/me/testnet.json", import.meta.url), "utf8"),
  );
  const [deploy] = evidence.transactions;
  invariant(
    evidence.chainId === chainId &&
      evidence.mode === "wallet" &&
      evidence.abiHash === abiHash &&
      deploy.step === "deploy",
  );
  return {
    contract: evidence.contract,
    codeHash: evidence.codeHash,
    signer: evidence.signer,
    deployment: deploy.hash,
    deploymentBlock: deploy.block,
  };
}

export function deploymentPin(
  env: NodeJS.ProcessEnv,
  contract: Address,
  signer: Address,
  policy: 0 | 1,
): Pin {
  const known = recordedDeployment();
  const deployment = env.NOVERA_DEPLOYMENT_TX?.toLowerCase();
  const deploymentBlock = env.NOVERA_DEPLOYMENT_BLOCK;
  const codeHash = env.NOVERA_RUNTIME_CODE_HASH?.toLowerCase();
  if (known.contract === contract) {
    if (
      known.signer !== signer ||
      policy !== 0 ||
      (deployment !== undefined && deployment !== known.deployment) ||
      (deploymentBlock !== undefined && deploymentBlock !== known.deploymentBlock) ||
      (codeHash !== undefined && codeHash !== known.codeHash)
    )
      throw new RangeError("Settlement configuration conflicts with the recorded deployment.");
    return known;
  }
  if (
    !deployment ||
    !isHash(deployment) ||
    deployment === zeroHash ||
    !codeHash ||
    !isHash(codeHash) ||
    codeHash === zeroHash ||
    !deploymentBlock ||
    !/^[1-9][0-9]{0,18}$/.test(deploymentBlock) ||
    !Number.isSafeInteger(Number(deploymentBlock))
  )
    throw new RangeError("Pin the deployment transaction, height and runtime code hash.");
  return { contract, signer, deployment, deploymentBlock, codeHash };
}

export function deploymentLedger(pin: Pin, transport: Transport, expectedMode: 0 | 1) {
  return (mode: "sync" | "rebuild" | "compare" = "sync") =>
    reconcile(
      {
        pin,
        transport,
        expectedMode,
        checkpoint: hubBlockOne,
        path: fileURLToPath(new URL("../../ledger.sqlite", import.meta.url)),
      },
      mode,
    );
}

// The independent evidence and keeper commands always target the recorded run.
export function hubLedger(mode: "sync" | "rebuild" | "compare" = "sync") {
  return deploymentLedger(recordedDeployment(), hubTransport(), 0)(mode);
}
