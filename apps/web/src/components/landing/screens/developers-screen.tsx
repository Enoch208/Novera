import { AppFrame } from "./app-frame";

import { ledger } from "./example-data";
const order = ledger.orders.find((o) => o.status === "finalized");
const response = JSON.stringify(
  {
    chainId: ledger.chainId,
    network: "Local Anvil",
    buyer: order?.buyer,
    status: order?.status,
    price: order?.price,
    reward: order?.reward,
    referrer: order?.referrer,
    withdrawals: order?.credits.map((c) => ({ recipient: c.recipient, units: c.amount })),
    remainingBudget: ledger.balance,
  },
  null,
  2,
);
const events = [
  "CampaignFunded",
  "OrderPaid",
  "PickupConfirmed",
  "CreditIssued × 2",
  "OrderResolved",
  "Withdrawal × 2",
] as const;
export function DevelopersScreen() {
  return (
    <AppFrame active="developers" title="Recorded settlement">
      <div className="flex h-[480px] gap-3">
        <div className="bg-ink flex-1 rounded-xl p-5 font-mono text-[11px] leading-[1.6]">
          <p className="text-faint">
            <span className="text-lime">LOCAL</span> Order B · Anvil
          </p>
          <pre className="text-soft mt-4 whitespace-pre">{response}</pre>
        </div>
        <div className="bg-surface border-hairline w-[260px] shrink-0 rounded-xl border p-4">
          <p className="text-[12px] font-medium">Events behind this receipt</p>
          <ol className="mt-3 flex flex-col gap-2">
            {events.map((event, index) => (
              <li key={event} className="flex items-center gap-2 text-[11px]">
                <span className="bg-pill text-muted flex size-5 items-center justify-center rounded-full text-[9px] font-semibold">
                  {index + 1}
                </span>
                <span className="font-mono">{event}</span>
              </li>
            ))}
          </ol>
          <p className="text-subtle mt-4 text-[10px]">
            Recorded on a local test chain. No real funds. Gas is separate from the reward.
          </p>
        </div>
      </div>
    </AppFrame>
  );
}
