import { mkdir, writeFile } from "node:fs/promises";
import { metaEarthTestnetConfig } from "@novera/protocol";
import { checkTestnet } from "../../../../packages/protocol/scripts/probe.ts";
import { matchHistory } from "./history.ts";
import { probeIdentity } from "./identity.ts";
import { hubBlockOne, hubRpc, hubTransport, verificationFailure } from "./network.ts";
import { recordedProof, verify } from "./proof.ts";

// Public reads plus a domain-bound challenge for a new ephemeral wallet.
// Never collect a participant's address, identity record, or signing key.
const proof = recordedProof();
async function probeHub() {
  const { evmRpcUrl } = metaEarthTestnetConfig(process.env.ME_EVM_RPC_URL ?? hubRpc);
  return checkTestnet(evmRpcUrl);
}
async function probeSettlement() {
  const run = await verify(proof, hubTransport(), hubBlockOne);
  matchHistory(proof, run);
  return {
    contract: run.contract,
    endBlock: run.endBlock,
    block: run.currentBlock,
    transactions: run.verifiedTransactions,
    historicalState: run.historicalState,
    outcomes: run.orders,
    withdrawals: run.withdrawalsUmec.length,
    gasDebitsVerified: run.gasDebits !== null,
    heldUmec: run.heldUmec,
  };
}
const [network, settlement, identity] = await Promise.allSettled([
  probeHub(),
  probeSettlement(),
  probeIdentity(),
]);
const active = network.status === "fulfilled";
const receipts = settlement.status === "fulfilled" ? settlement.value : null;
const diagnostic = identity.status === "fulfilled" ? identity.value : null;
const mismatch =
  settlement.status === "rejected" && verificationFailure(settlement.reason).status === "mismatch";
const verified = receipts?.historicalState === "archive";
const unlinked = diagnostic?.status === "missing";
const result = {
  version: 1,
  checkedAtUtc: new Date().toISOString(),
  network: proof.network,
  chainId: proof.chainId,
  layer: "hub",
  provider: "https",
  mode: proof.mode,
  participation: "internal testnet rehearsal",
  checks: {
    advancingBlocks: active ? "pass" : "unavailable",
    settlement: receipts
      ? verified
        ? "pass"
        : "reconstructed"
      : mismatch
        ? "mismatch"
        : "unavailable",
    walletChallenge: diagnostic?.controlVerified ? "pass" : "unavailable",
    unlinkedLookup: unlinked
      ? "pass"
      : diagnostic?.status === "unavailable" || !diagnostic
        ? "unavailable"
        : "mismatch",
    consentingLinkedPair: "untested",
    independentBrowserPayment: "untested",
    vendorPilot: "untested",
  },
  blocks: active ? network.value : null,
  receipts,
  identity: diagnostic,
};
const dir = new URL("../../evidence/", import.meta.url);
await mkdir(dir, { recursive: true, mode: 0o700 });
const output = JSON.stringify(result, null, 2) + "\n";
await writeFile(new URL("capabilities.json", dir), output, { mode: 0o600 });
process.stdout.write(output);
if (mismatch || result.checks.unlinkedLookup === "mismatch") process.exitCode = 1;
else if (!active || !verified || !unlinked) process.exitCode = 2;
