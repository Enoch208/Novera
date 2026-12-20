import { createHash } from "node:crypto";
import { recordedHistory } from "./history.ts";
import { formatUnits } from "viem";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { type PublicReceiptV1, evmUnitsPerUmec } from "@novera/protocol";
import type { verify } from "./proof.ts";

type Run = Awaited<ReturnType<typeof verify>>;
type ExportData = Omit<Run, "orders" | "receipts"> & {
  orders: string[];
  receipts: (Run["receipts"][number] | PublicReceiptV1)[];
};
const utc = (timestamp: string) =>
  new Date(Number(timestamp) * 1000).toISOString().replace("T", " ").replace(".000Z", " UTC");
function amount(value: string) {
  const n = BigInt(value);
  if (n % evmUnitsPerUmec !== 0n) throw Error("Unsupported unit precision");
  return String(n / evmUnitsPerUmec);
}
function escape(value: unknown) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function report(result: ExportData, commit: string) {
  const {
    contract,
    chainId,
    receipts,
    availableUmec,
    heldUmec,
    endBlock,
    verifiedTransactions,
    gasDebits,
  } = result;
  const rows = receipts.flatMap((r, index) =>
    r.timeline.map((t) => ({
      offer: index === 0 ? "A" : "B",
      outcome: r.status,
      event: t.name,
      time: utc(t.timestamp),
      block: t.block,
      logIndex: t.logIndex,
      tx: t.transaction,
    })),
  );
  const paid = receipts.filter((r) => r.status === "finalized");
  const total = (values: string[]) => String(values.reduce((sum, v) => sum + BigInt(v), 0n));
  const retained = amount(total(paid.map((r) => r.price)));
  const spent = amount(total(paid.map((r) => r.reward)));
  const gas = gasDebits
    ? formatUnits(BigInt(total(gasDebits)), String(evmUnitsPerUmec).length - 1)
    : null;
  const fees =
    gas === null
      ? "Historical wallet fees are unavailable."
      : "The three sending wallets paid " +
        gas +
        " in network fees across " +
        String(verifiedTransactions) +
        " transactions.";
  const basis =
    result.historicalState === "reconstructed"
      ? "Reconstructed from confirmed logs. Current balances were checked separately."
      : "Historical balances verified against archived state.";
  const start = rows[0];
  const finish = rows.at(-1);
  if (!start || !finish) throw Error("Incomplete receipt timeline");
  const table = (head: string[], values: (string | number)[][]) =>
    "<table><thead><tr>" +
    head.map((h) => "<th>" + escape(h) + "</th>").join("") +
    "</tr></thead><tbody>" +
    values
      .map((cells) => "<tr>" + cells.map((c) => "<td>" + escape(c) + "</td>").join("") + "</tr>")
      .join("") +
    "</tbody></table>";
  const html = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Novera · Historical testnet settlement</title>
<style>body{font:16px/1.55 system-ui;color:#1b2b2a;margin:3% auto;padding:0 4%;max-width:960px}h1,h2{line-height:1.15}h2{margin-top:2em}strong{color:#006651}code,td{overflow-wrap:anywhere}table{width:100%;border-collapse:collapse;font-size:14px;font-variant-numeric:tabular-nums}th,td{text-align:left;border-bottom:1px solid #ccd4d4;padding:.6em .3em;vertical-align:top}thead{background:#edf5f2}tr{break-inside:avoid}small{display:block;font:12px/1.6 monospace;overflow-wrap:anywhere}@media print{section{break-before:page}}</style>
<main><strong>HISTORICAL RECORD · INTERNAL TESTNET REHEARSAL</strong>
<h1>Novera settlement</h1><p>${escape(start.time)} to ${escape(finish.time)} · Meta Earth Hub · Chain ${String(chainId)}</p><p>${basis}</p>
<p>One wallet paid for two orders from the same merchant. The first refund released the reward reservation. The second order settled after the pickup hold and earned a referral reward.</p>
${table(
  ["Offer", "Outcome", "Buyer paid", "Reward spent", "Budget left"],
  receipts.map((r, i) => [
    i === 0 ? "A" : "B",
    r.status,
    amount(r.price),
    r.status === "finalized" ? amount(r.reward) : "0",
    availableUmec[i] ?? "",
  ]),
)}
<p>All amounts use testnet umec. The merchant retained ${retained} in sales, spent ${spent} in rewards and left ${escape(heldUmec)} in the contract. ${fees}</p>
<h2>Completed withdrawals</h2>
${table(
  ["Recipient", "Amount", "Withdrawal transaction"],
  receipts.flatMap((r) =>
    r.credits.map((c) => [
      c.kind === "buyerRefund" ? "Buyer" : c.kind === "saleProceeds" ? "Merchant" : "Referrer",
      amount(c.amount),
      c.withdrawn ?? "Pending",
    ]),
  ),
)}
<h2>How to verify</h2><p>Run <code>pnpm verify:me</code> at the revision below. Match the event names, blocks and log indexes against the public transaction receipts. This snapshot ends at block ${escape(endBlock)}. Public transactions can reveal wallet addresses.</p>
<small>Contract ${escape(contract)}<br>Revision ${escape(commit)}</small>
<section><h2>Historical event sequence</h2><p>Credits record amounts owed. Withdrawals record completed transfers.</p>
${table(
  ["Offer", "Time", "Event", "Block / log", "Transaction"],
  rows.map((row) => [
    row.offer,
    row.time,
    row.event,
    row.block + " / " + String(row.logIndex),
    row.tx,
  ]),
)}</section></main></html>`;
  const csv =
    [
      "network,chain_id,participation,through_block,paid,picked_up,refunded,finalized,withdrawals,retained_umec,reward_umec,fees_umec,historical_state",
      [
        "testnet",
        chainId,
        "internal",
        endBlock,
        receipts.length,
        receipts.filter((r) => r.unlockAt).length,
        receipts.filter((r) => r.status === "refunded").length,
        paid.length,
        receipts.flatMap((r) => r.credits).filter((c) => c.withdrawn).length,
        retained,
        spent,
        gas,
        result.historicalState,
      ].join(","),
    ].join("\r\n") + "\r\n";
  return { html, csv };
}
export const evidenceDir = new URL("../../evidence/", import.meta.url);
export function revision() {
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: new URL(".", import.meta.url),
    encoding: "utf8",
  }).trim();
}

export function exportFiles(result: ExportData, commit: string, verifiedUtc: string) {
  const { html, csv } = report(result, commit);
  const history = recordedHistory();
  const files = [
    ["settlement.html", html],
    ["metrics.csv", csv],
    [
      "receipts.json",
      JSON.stringify({ commit, participation: "internal", ...result }, null, 2) + "\n",
    ],
    ["history.json", JSON.stringify(history, null, 2) + "\n"],
  ] as const;
  const manifest = {
    schemaVersion: 1,
    commit,
    verifiedUtc,
    network: history.network,
    chainId: history.chainId,
    contract: history.contract,
    policy: history.mode,
    participation: history.participation,
    deploymentBlock: history.deploymentBlock,
    endBlock: history.endBlock,
    startedUtc: history.startedUtc,
    endedUtc: history.endedUtc,
    abiHash: history.abiHash,
    codeHash: history.codeHash,
    verification: result.historicalState,
    verify: history.verify,
    files: files.map(([name, data]) => ({
      name,
      sha256: createHash("sha256").update(data).digest("hex"),
    })),
  };
  return [...files, ["manifest.json", JSON.stringify(manifest, null, 2) + "\n"] as const] as const;
}

export async function exportRun(result: Run) {
  const files = exportFiles(result, revision(), new Date().toISOString());
  await mkdir(evidenceDir, { recursive: true, mode: 0o700 });
  for (const [file, contents] of files) {
    await writeFile(new URL(file, evidenceDir), contents, { mode: 0o600 });
  }
}
