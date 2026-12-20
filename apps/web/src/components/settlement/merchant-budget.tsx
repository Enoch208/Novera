"use client";
import { useLayoutEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { CopyField } from "@/components/ui/copy-field";
import type { Budget } from "@/lib/settlement/budget";
import { money } from "@/lib/settlement/offer";
import { ActionReview } from "./action-review";
import type { useCheckout } from "./use-checkout";

export function MerchantBudget({
  flow,
  budget,
  standalone = false,
}: {
  flow: ReturnType<typeof useCheckout>;
  budget: Budget | undefined;
  standalone?: boolean;
}) {
  const { action, message, manage, busy } = flow;
  const section = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (budget && !standalone) {
      section.current?.focus({ preventScroll: true });
      section.current?.scrollIntoView({ block: "center", behavior: "instant" });
    }
  }, [budget, standalone]);
  return (
    <div
      ref={section}
      tabIndex={-1}
      className="border-line outline-none scroll-mt-24 scroll-mb-6 space-y-3 border-t pt-4"
    >
      {budget && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-medium">{budget.closed ? "Offer closed" : "Reward budget"}</h3>
            <span className="text-muted text-sm">
              {budget.orders} {budget.orders === 1 ? "order" : "orders"}
            </span>
          </div>
          <dl className="bg-soft divide-line divide-y rounded-xl px-4 text-sm">
            {(
              [
                ["Deposited", budget.deposit],
                ["Available", budget.available],
                ["Reserved", budget.reserved],
                ["Earned by referrers", budget.earned],
                ["Reclaimed", budget.reclaimed],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="flex flex-wrap justify-between gap-1 py-2.5">
                <dt>{label}</dt>
                <dd className="font-mono tabular-nums">{money(value)}</dd>
              </div>
            ))}
          </dl>
          <p className="text-muted text-sm">
            Confirmed at block {budget.block}. Reserved rewards stay with open orders.
          </p>
          {budget.credits.map((c) => (
            <div key={c.allocationId} className="space-y-2">
              <p className="text-sm">
                {c.kind === "saleProceeds" ? "Sale proceeds" : "Reclaimed budget"} ·{" "}
                {money(c.amount)}
              </p>
              {c.withdrawal ? (
                <CopyField
                  value={c.withdrawal.transaction}
                  label="Copy withdrawal"
                  copiedMessage="Transaction hash copied"
                />
              ) : (
                !action && (
                  <Button
                    size="sm"
                    disabled={!!busy}
                    onClick={() => {
                      manage("withdraw", false, c.allocationId);
                    }}
                  >
                    Withdraw {money(c.amount)}
                  </Button>
                )
              )}
            </div>
          ))}
        </>
      )}
      {message && (
        <p role="alert" className="text-sm">
          {message}
        </p>
      )}
      {action ? (
        <ActionReview flow={flow} />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            size="sm"
            loading={!!busy}
            loadingLabel={busy}
            onClick={() => {
              manage();
            }}
          >
            {budget ? "Refresh budget" : "Review budget"}
          </Button>
          {budget &&
            (!budget.closed ? (
              <Button
                variant="ghost"
                size="sm"
                disabled={!!busy}
                onClick={() => {
                  manage("close");
                }}
              >
                Close offer
              </Button>
            ) : (
              BigInt(budget.available) > 0n && (
                <Button
                  size="sm"
                  disabled={!!busy}
                  onClick={() => {
                    manage("reclaimAvailable");
                  }}
                >
                  Reclaim {money(budget.available)}
                </Button>
              )
            ))}
        </div>
      )}
    </div>
  );
}
