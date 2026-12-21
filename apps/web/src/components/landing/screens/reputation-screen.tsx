import { CheckmarkBadge01Icon, Clock01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { AppFrame } from "./app-frame";
import { exampleToken } from "./example-data";

const stats = [
  { label: "Kept orders", value: "1" },
  { label: "Refunds", value: "1" },
  { label: "Rewards paid", value: "2 " + exampleToken },
  { label: "Budget remaining", value: "18" },
] as const;
const receipts = [
  { product: "Buyer refund", merchant: "Offer A · Ada", amount: "+20", settled: true },
  { product: "Shop proceeds", merchant: "Offer B · Campus Kitchen", amount: "+20", settled: true },
  { product: "Referral reward", merchant: "Offer B · Tobi", amount: "+2", settled: true },
];
export function ReputationScreen() {
  return (
    <AppFrame active="reputation" title="Sale receipts" source="Recorded sale">
      <div className="flex h-[480px] flex-col gap-3">
        <div className="bg-surface border-hairline flex items-center gap-4 rounded-xl border p-4">
          <span className="bg-lilac text-ink flex size-12 items-center justify-center rounded-xl text-[18px] font-semibold">
            C
          </span>
          <div className="flex-1">
            <p className="text-[15px] font-medium">Campus Kitchen</p>
            <p className="text-muted text-[11px]">Two recommendations · One buyer wallet</p>
          </div>
          <span className="bg-pill text-ink rounded-full px-3 py-1.5 text-[11px] font-medium">
            ME Hub testnet
          </span>
        </div>
        <div className="grid grid-cols-4 gap-3">
          {stats.map((stat) => (
            <div key={stat.label} className="bg-surface border-hairline rounded-xl border p-4">
              <p className="text-muted text-[10px]">{stat.label}</p>
              <p className="mt-1.5 font-mono text-[18px]">{stat.value}</p>
            </div>
          ))}
        </div>
        <div className="bg-surface border-hairline flex-1 rounded-xl border p-4">
          <p className="text-[12px] font-medium">Withdrawals</p>
          <ul className="mt-3 flex flex-col">
            {receipts.map((receipt) => (
              <li
                key={receipt.product}
                className="border-hairline flex items-center justify-between border-t py-2.5 text-[11px]"
              >
                <span>
                  {receipt.product}
                  <span className="text-muted block text-[10px]">{receipt.merchant}</span>
                </span>
                <span
                  className={`flex items-center gap-1.5 rounded-full px-2 py-1 text-[10px] font-medium ${receipt.settled ? "bg-lime-soft text-lime-ink" : "bg-amber-soft text-amber-ink"}`}
                >
                  <HugeiconsIcon
                    icon={receipt.settled ? CheckmarkBadge01Icon : Clock01Icon}
                    size={12}
                    aria-hidden="true"
                  />
                  {receipt.settled ? "Withdrawn" : "Pending, not counted yet"}
                </span>
                <span className="w-14 text-right font-mono">{receipt.amount}</span>
              </li>
            ))}
          </ul>
          <p className="text-muted mt-3 text-[10px]">
            The buyer, seller and referrer each withdrew their own credit. Gas is separate.
          </p>
        </div>
      </div>
    </AppFrame>
  );
}
