import { isDeepStrictEqual } from "node:util";
import { readFileSync } from "node:fs";
import { check } from "./network.ts";
import type { Proof, verify } from "./proof.ts";

type Run = Awaited<ReturnType<typeof verify>>;

// Build the public replay from fields verified at the run's ending block.
// Current balances, signer addresses and private order handles are excluded.
export function publicHistory(proof: Proof, result: Run) {
  const transactions = proof.transactions.map(({ step, hash, block }, i) => {
    const timestampUtc = result.transactionTimes[i];
    check(timestampUtc, "INCOMPLETE_HISTORY");
    return { step, hash, block, timestampUtc };
  });
  const start = transactions[0];
  const finish = transactions.at(-1);
  check(
    start &&
      finish &&
      start.step === "deploy" &&
      finish.block === result.endBlock &&
      proof.contract === result.contract &&
      result.verifiedTransactions === transactions.length,
    "INCOMPLETE_HISTORY",
  );
  return {
    version: 1,
    status: "historical",
    participation: "internal testnet rehearsal",
    network: proof.network,
    chainId: result.chainId,
    mode: proof.mode,
    contract: result.contract,
    deploymentBlock: start.block,
    endBlock: result.endBlock,
    startedUtc: start.timestampUtc,
    endedUtc: finish.timestampUtc,
    abiHash: proof.abiHash,
    codeHash: proof.codeHash,
    creationHash: proof.creationHash,
    unit: proof.unit,
    evmUnitsPerUmec: proof.evmUnitsPerUmec,
    heldUmec: result.heldUmec,
    availableUmec: result.availableUmec,
    withdrawalsUmec: result.withdrawalsUmec,
    receipts: result.receipts,
    transactions,
    verify: "pnpm verify:me",
  };
}

export function recordedHistory() {
  return JSON.parse(
    readFileSync(new URL("./testnet-history.json", import.meta.url), "utf8"),
  ) as ReturnType<typeof publicHistory>;
}

export function matchHistory(proof: Proof, result: Run) {
  check(
    isDeepStrictEqual(publicHistory(proof, result), recordedHistory()),
    "HISTORICAL_REPLAY_MISMATCH",
  );
}
