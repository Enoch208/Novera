import { eligibilityMode } from "@novera/protocol";
import { getAddress, isAddress, isHex, zeroAddress, type Hex, type Transport } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { deploymentPin, recordedDeployment } from "../../src/ledger/hub.ts";
import { reconcile } from "../../src/ledger/sync.ts";
import { check, connect } from "./network.ts";
import { dueOrders, finalizeDue } from "./jobs.ts";

// The keeper runs separately from checkout. A public signer address is enough
// to verify this contract. Never load the permit or identity signing secrets.
export function keeperDeployment(env: NodeJS.ProcessEnv) {
  const contract = env.NOVERA_SETTLEMENT_ADDRESS;
  const signer = env.NOVERA_PERMIT_SIGNER_ADDRESS;
  const mode = env.NOVERA_ELIGIBILITY_MODE ?? "wallet";
  check(mode === "wallet" || mode === "meId", "INVALID_KEEPER_MODE");
  const expectedMode = eligibilityMode[mode];
  if (contract === undefined) {
    check(
      [
        signer,
        env.NOVERA_DEPLOYMENT_TX,
        env.NOVERA_DEPLOYMENT_BLOCK,
        env.NOVERA_RUNTIME_CODE_HASH,
      ].every((v) => v === undefined) && mode === "wallet",
      "KEEPER_DEPLOYMENT_REQUIRED",
    );
    return { pin: recordedDeployment(), expectedMode, mode };
  }
  check(
    isAddress(contract) &&
      contract !== zeroAddress &&
      signer &&
      isAddress(signer) &&
      signer !== zeroAddress,
    "INVALID_KEEPER_DEPLOYMENT",
  );
  return {
    pin: deploymentPin(env, getAddress(contract), getAddress(signer), expectedMode),
    expectedMode,
    mode,
  };
}
export function keeperAccount(env: NodeJS.ProcessEnv) {
  const key = env.NOVERA_TESTNET_KEEPER_KEY;
  check(
    !env.NOVERA_PERMIT_SIGNER_KEY && !env.NOVERA_ME_ID_KEY_V1 && isHex(key) && key.length === 66,
    "SEPARATE_KEEPER_KEY_REQUIRED",
  );
  return privateKeyToAccount(key);
}

type Run = {
  target: ReturnType<typeof keeperDeployment>;
  transport: Transport;
  checkpoint: Hex;
  ledgerPath: string;
  journalPath: string;
  maxGasPrice: bigint;
  account?: PrivateKeyAccount | undefined;
};
export async function runKeeper({
  target,
  transport,
  checkpoint,
  ledgerPath,
  journalPath,
  account,
  maxGasPrice,
}: Run) {
  const { pin, expectedMode, mode } = target;
  const ledger = await reconcile({ pin, expectedMode, transport, checkpoint, path: ledgerPath });
  const ids = dueOrders(ledger.receipts, ledger.timestamp);
  const report = {
    contract: ledger.contract,
    mode,
    height: String(ledger.height),
    mature: ids.length,
    broadcastEnabled: !!account,
  };
  if (!account) return report;
  check(
    account.address !== pin.signer &&
      !ledger.campaigns.some((c) => c.owner === account.address) &&
      !ledger.receipts.some((r) => r.referrer === account.address || r.buyer === account.address),
    "SEPARATE_KEEPER_KEY_REQUIRED",
  );
  const result = await finalizeDue(
    {
      client: connect(transport),
      account,
      checkpoint,
      maxGasPrice,
      contract: ledger.contract,
      path: journalPath,
    },
    ids,
  );
  return { ...report, ...result };
}
