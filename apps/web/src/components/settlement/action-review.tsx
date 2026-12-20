"use client";
import { useLayoutEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { money } from "@/lib/settlement/offer";
import type { Update } from "@/lib/settlement/status";
import type { useCheckout } from "./use-checkout";
export const operations = {
  close: [
    "Close offer",
    "Approve closure",
    "Closing permanently stops new orders. Existing orders and reserved rewards stay protected.",
  ],
  reclaimAvailable: [
    "Reclaim available funds",
    "Approve reclaim",
    "Only the available balance becomes a credit. You can withdraw it separately. A later refund may free more funds.",
  ],
  refund: [
    "Refund buyer",
    "Approve full refund",
    "The full order price becomes a buyer credit. The reserved reward returns to your offer.",
  ],
  confirmPickup: [
    "Confirm pickup",
    "I received my item",
    "Confirm only after you receive the item. You’ll lose the option to cancel. During the return window, only the shop can issue a refund.",
  ],
  cancel: [
    "Cancel order",
    "Approve cancellation",
    "This ends your order. The full price becomes a refund credit. You’ll withdraw it in a separate transaction.",
  ],
  expirePickup: [
    "Release missed pickup",
    "Approve release",
    "The pickup deadline has passed. Only the buyer can withdraw the full refund. The reserved reward returns to the shop.",
  ],
  finalize: [
    "Finalize order",
    "Approve settlement",
    "The return window has closed. This credits the shop with the price and the referrer with the reward.",
  ],
  withdraw: [
    "Withdraw refund",
    "Approve withdrawal",
    "This sends your full refund credit to the wallet that paid.",
  ],
} as const satisfies Record<Update, readonly [string, string, string]>;

export function ActionReview({ flow }: { flow: ReturnType<typeof useCheckout> }) {
  const { action, busy, manage, dismissAction, result } = flow;
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (action) {
      panel.current?.focus({ preventScroll: true });
      panel.current?.scrollIntoView({ block: "center", behavior: "instant" });
    }
  }, [action]);

  if (!action) return null;
  const credit =
    result?.type === "funded" && action.operation === "withdraw"
      ? result.budget?.credits.find((c) => c.allocationId === action.id)
      : null;
  const payout =
    action.operation === "withdraw" && result?.type === "paid"
      ? result.order.credits.find((c) => c.allocationId === action.id)
      : null;
  const copy =
    payout && payout.kind !== "buyerRefund"
      ? ([
          "Withdraw credit",
          "Approve withdrawal",
          "Send " + money(payout.amount) + " to your connected wallet.",
        ] as const)
      : credit
        ? ([
            "Withdraw credit",
            "Approve withdrawal",
            "Send " + money(credit.amount) + " to the wallet that funded this offer.",
          ] as const)
        : operations[action.operation];
  return (
    <div
      ref={panel}
      tabIndex={-1}
      className="bg-soft scroll-mt-24 scroll-mb-24 lg:scroll-mb-6 space-y-3 rounded-xl p-4 outline-none"
    >
      <h3 className="font-medium">{copy[0]}</h3>
      <p className="text-body text-sm">{copy[2]}</p>
      <p className="text-sm">
        Estimated gas reserve ·{" "}
        <span className="font-mono">{money(action.preview.feeReserveEvm)}</span>
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          onClick={() => {
            manage(action.operation, true, action.id);
          }}
          loading={!!busy}
          loadingLabel={busy}
        >
          {copy[1]}
        </Button>
        <Button variant="ghost" disabled={!!busy} onClick={dismissAction}>
          Back
        </Button>
      </div>
    </div>
  );
}
