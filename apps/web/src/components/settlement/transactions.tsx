import { CopyButton, CopyField } from "@/components/ui/copy-field";
import type { RecordData } from "@/lib/settlement/replay";
import { Card } from "@/components/ui/card";

const names: Record<string, string> = {
  deploy: "Contract deployed",
  fundA: "Shop funded offer A",
  fundB: "Shop funded offer B",
  buyerFloat: "Buyer test funds",
  referrerGas: "Referrer gas funds",
  firstPayment: "First payment",
  firstPickup: "First pickup",
  refund: "Shop approved refund",
  refundWithdrawal: "Buyer withdrew refund",
  secondPayment: "Second payment",
  secondPickup: "Second pickup",
  finalize: "Sale finalized",
  saleWithdrawal: "Shop withdrew proceeds",
  rewardWithdrawal: "Tobi withdrew reward",
};

export function Transactions({ record }: { record: RecordData }) {
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-2xl font-medium">Transaction record</h2>
        <a
          className="text-sm font-medium underline underline-offset-4"
          href="/judge/record"
          download
        >
          Download sale record
        </a>
      </div>
      <Card>
        <p className="text-body text-sm">
          {record.network} · Chain {record.chainId} · {record.transactions.length} transactions ·
          Times in UTC
        </p>
        <ol className="divide-line my-3 divide-y">
          {record.transactions.map(({ hash, step, block, timestampUtc }) => (
            <li
              key={hash}
              id={"tx-" + hash}
              tabIndex={-1}
              className="target:bg-soft flex scroll-mt-28 flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5 text-sm tabular-nums"
            >
              <div className="flex items-center gap-3">
                <time className="text-muted" dateTime={timestampUtc}>
                  {timestampUtc.slice(11, 19)}
                </time>
                <span className="font-medium">{names[step] ?? step}</span>
              </div>
              <div className="text-muted flex flex-wrap items-center gap-x-3">
                <span>Block {block}</span>
                <code className="text-xs" title={hash}>
                  {hash.slice(0, 8)}…{hash.slice(-6)}
                </code>
                <CopyButton
                  value={hash}
                  label={"Copy " + (names[step] ?? step) + " hash"}
                  copiedMessage="Transaction hash copied"
                />
              </div>
            </li>
          ))}
        </ol>
        <details className="border-line border-t pt-4 text-sm">
          <summary className="cursor-pointer font-medium">Check the contract and balances</summary>
          <div className="text-body mt-3 space-y-3">
            <p>
              At block {record.endBlock}, {record.heldUmec} umec remained across the two offers.
              Amounts are in umec, the smallest Hub unit of test MEC. Network fees are separate.
            </p>
            <CopyField
              label="Copy settlement contract"
              value={record.contract}
              copiedMessage="Contract copied"
            />
            <p>
              From a checkout of the repository, run <code>{record.verify}</code> to compare the
              receipts and balances with ME Hub.
            </p>
          </div>
        </details>
      </Card>
    </section>
  );
}
