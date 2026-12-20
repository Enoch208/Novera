import { isDeepStrictEqual } from "node:util";
import { readFileSync } from "node:fs";
import { check } from "./network.ts";
import { recordedProof, type Proof, type verify } from "./proof.ts";
import { readPublicReceiptV1 } from "@novera/protocol";
import { z } from "zod";

type Run = Awaited<ReturnType<typeof verify>>;

// Build the public replay from fields verified at the run's ending block.
// Current balances, signer addresses and private order handles are excluded.
export function publicHistory<R>(
  proof: Proof,
  result: Pick<
    Run,
    | "chainId"
    | "contract"
    | "endBlock"
    | "transactionTimes"
    | "verifiedTransactions"
    | "heldUmec"
    | "availableUmec"
    | "withdrawalsUmec"
  > & { receipts: R },
) {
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

const replayInput = z.object({
  receipts: z.array(z.unknown()).length(2),
  transactions: z.array(z.object({ timestampUtc: z.iso.datetime({ precision: 3 }) })).length(14),
});

// Reconstruct the allowlisted public artifact before serving it, even when
// RPC access is unavailable. This check does not attest to current state.
export function readHistory(value: unknown) {
  const proof = recordedProof();
  const parsed = replayInput.safeParse(value);
  const invalid = "HISTORICAL_REPLAY_MISMATCH";
  check(parsed.success, invalid);
  const times = parsed.data.transactions.map((t) => t.timestampUtc);
  const last = proof.transactions.at(-1);
  check(last && times.every((t, i) => i === 0 || String(times[i - 1]) <= t), invalid);
  const mask = (v: string) => v.slice(0, 6) + "…" + v.slice(-4);
  const receipts = parsed.data.receipts.map((raw, i) => {
    const r = readPublicReceiptV1(raw, proof.contract);
    const returned = i === 0;
    const steps = returned
      ? ["firstPayment", "firstPickup", "refund", "refund", "refundWithdrawal"]
      : [
          "secondPayment",
          "secondPickup",
          "finalize",
          "finalize",
          "finalize",
          "saleWithdrawal",
          "rewardWithdrawal",
        ];
    check(
      r.mode === proof.mode &&
        r.status === (returned ? "refunded" : "finalized") &&
        r.seller === mask(proof.owner) &&
        r.referrer === mask(returned ? proof.first : proof.second) &&
        r.price === String(BigInt(proof.expected.price) * BigInt(proof.evmUnitsPerUmec)) &&
        r.reward === String(BigInt(proof.expected.reward) * BigInt(proof.evmUnitsPerUmec)) &&
        r.confirmedThrough === undefined &&
        r.timeline.length === steps.length,
      invalid,
    );
    for (const [j, event] of r.timeline.entries()) {
      const k = proof.transactions.findIndex((tx) => tx.step === steps[j]);
      const tx = proof.transactions[k];
      check(
        tx &&
          event.transaction === tx.hash &&
          event.block === tx.block &&
          Number(event.timestamp) * 1000 === Date.parse(times[k] ?? ""),
        invalid,
      );
    }
    for (const [j, credit] of r.credits.entries()) {
      const step = returned ? "refundWithdrawal" : j === 0 ? "saleWithdrawal" : "rewardWithdrawal";
      check(credit.withdrawn === proof.transactions.find((t) => t.step === step)?.hash, invalid);
    }
    return r;
  });
  const rebuilt = publicHistory(proof, {
    chainId: proof.chainId,
    contract: proof.contract,
    endBlock: last.block,
    transactionTimes: times,
    verifiedTransactions: times.length,
    heldUmec: proof.expected.balance,
    availableUmec: proof.expected.available,
    withdrawalsUmec: proof.expected.withdrawals,
    receipts,
  });
  check(isDeepStrictEqual(rebuilt, value), invalid);
  return rebuilt;
}

export function recordedHistory() {
  return readHistory(
    JSON.parse(readFileSync(new URL("./testnet-history.json", import.meta.url), "utf8")),
  );
}

export function matchHistory(proof: Proof, result: Run) {
  check(
    isDeepStrictEqual(publicHistory(proof, result), recordedHistory()),
    "HISTORICAL_REPLAY_MISMATCH",
  );
}

// The public explorer's home page and the full transaction hash remain
// usable independently of the local replay.
export const testnetExplorer = "https://www.explorer-testnet.me/";
export const replayPath = (hash: string) => "/judge/replay/" + hash;

export function replayTransaction(history: ReturnType<typeof recordedHistory>, hash: string) {
  const transaction = history.transactions.find((t) => t.hash === hash.toLowerCase());
  if (!transaction) return null;
  const { network, chainId, contract, mode, status, participation, verify } = history;
  const events = history.receipts.flatMap((receipt) =>
    receipt.timeline
      .filter((e) => e.transaction === transaction.hash)
      .map(({ name, logIndex }) => ({ name, logIndex })),
  );
  const payouts = history.receipts.flatMap((r) =>
    r.credits.flatMap((c) => {
      const event =
        c.issued === transaction.hash
          ? "CreditIssued"
          : c.withdrawn === transaction.hash
            ? "Withdrawal"
            : null;
      return event ? [{ event, kind: c.kind, amountEvm: c.amount }] : [];
    }),
  );
  return {
    version: 1,
    status,
    network,
    chainId,
    contract,
    mode,
    participation,
    transaction,
    events,
    payouts,
    explorer: testnetExplorer,
    verify,
  };
}
