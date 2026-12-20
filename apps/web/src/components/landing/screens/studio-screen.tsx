import { AppFrame } from "./app-frame";
import { exampleSplit, exampleToken } from "./example-data";

const terms = [
  { label: "Fixed reward", value: "2 units" },
  { label: "Five rewards", value: "10 units funded" },
  { label: "Pickup deadline", value: "15 minutes" },
  { label: "Return window", value: "60 seconds" },
] as const;
const previews = [
  { label: "Buyer pays", rows: ["20 units"] },
  { label: "Shop receives", rows: ["20 units"] },
  { label: "Tobi earns from the shop’s budget", rows: ["2 units"] },
] as const;
export function StudioScreen() {
  return (
    <AppFrame
      active="studio"
      title="Reward budget"
      actions={
        <span className="bg-ink text-soft rounded-full px-3.5 py-1.5 text-[11px] font-medium">
          Review funding
        </span>
      }
    >
      <div className="flex h-[480px] gap-3">
        <div className="bg-surface border-hairline flex-1 rounded-xl border p-5">
          <p className="text-[13px] font-medium">Campus Kitchen · Offer B</p>
          <div className="mt-4 grid grid-cols-4 gap-2">
            {terms.map((term) => (
              <div key={term.label} className="border-hairline rounded-lg border px-3 py-2.5">
                <p className="text-subtle text-[10px]">{term.label}</p>
                <p className="mt-1 text-[12px] font-medium">{term.value}</p>
              </div>
            ))}
          </div>
          <p className="mt-6 text-[12px] font-medium">Share of the earned reward</p>
          <ul className="mt-3 flex flex-col gap-3">
            {exampleSplit.map((row) => (
              <li key={row.role} className="flex items-center gap-3 text-[11px]">
                <span className="text-muted w-16">{row.name}</span>
                <span className="bg-pill h-2 flex-1 rounded-full">
                  <span
                    className="bg-olive block h-full rounded-full"
                    style={{ width: row.weight }}
                  />
                </span>
                <span className="w-10 text-right font-mono">{row.weight}</span>
              </li>
            ))}
          </ul>
          <p className="bg-lime-soft text-olive mt-5 rounded-lg px-3 py-2 text-[11px] font-medium">
            Only the referrer on the first kept order earns the reward.
          </p>
        </div>
        <div className="bg-surface border-hairline w-[300px] shrink-0 rounded-xl border p-5">
          <p className="text-[13px] font-medium">Preview a 20 {exampleToken} sale</p>
          <p className="text-subtle mt-1 text-[10px]">
            The shop funds 2 {exampleToken} separately.
          </p>
          <div className="mt-4 flex flex-col gap-3">
            {previews.map((preview) => (
              <div key={preview.label} className="bg-soft rounded-lg p-3">
                <p className="text-muted text-[10px] font-medium">{preview.label}</p>
                <div className="mt-2 flex gap-1.5">
                  {preview.rows.map((amount, index) => (
                    <span
                      key={`${preview.label}-${String(index)}`}
                      className="bg-surface border-hairline flex-1 rounded-md border py-1.5 text-center font-mono text-[11px]"
                    >
                      {amount}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <p className="text-subtle mt-4 text-[10px]">
            That leaves the shop 18 units before gas and other costs.
          </p>
        </div>
      </div>
    </AppFrame>
  );
}
