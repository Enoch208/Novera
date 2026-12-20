"use client";

import { useLayoutEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { CopyField } from "@/components/ui/copy-field";
import { refundCredit } from "@/lib/settlement/buyer";
import { money, when } from "@/lib/settlement/offer";
import type { BuyerOperation, BuyerOrder } from "@/lib/settlement/status";
import type { useCheckout } from "./use-checkout";

const operations = {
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
    "The collection deadline has passed. The full price becomes a refund credit that you can withdraw.",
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
} as const satisfies Record<BuyerOperation, readonly [string, string, string]>;

export function BuyerControls({
  order,
  flow,
}: {
  order: BuyerOrder;
  flow: ReturnType<typeof useCheckout>;
}) {
  const { busy, action, message, manage, dismissAction } = flow;
  const refund = refundCredit(order);
  const latest = refund?.withdrawn ?? order.resolution ?? order.pickup;
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (action) {
      panel.current?.focus({ preventScroll: true });
      panel.current?.scrollIntoView({ block: "center", behavior: "instant" });
    }
  }, [action]);
  return (
    <div className="border-line space-y-3 border-t pt-4">
      {order.readyAt && order.status === "paid" && <p className="font-medium">Ready for pickup</p>}
      {order.status === "holding" && order.pickup && (
        <p className="text-body text-sm">
          Pickup confirmed. The return window{" "}
          {order.actions.some((a) => a.method === "finalize") ? "closed" : "closes"} at{" "}
          {when(order.pickup.unlockAt)}.
        </p>
      )}
      {order.status === "finalized" && (
        <p>Sale finalized. The shop and referrer received their credits.</p>
      )}
      {refund && (
        <p className="font-medium">
          {refund.withdrawn ? "Refund withdrawn" : "Refund credit"} · {money(refund.amount)}
        </p>
      )}
      {latest && (
        <CopyField
          label="Copy order update"
          value={latest.transaction}
          copiedMessage="Transaction hash copied"
        />
      )}
      {message && (
        <p role="alert" className="text-sm">
          {message}
        </p>
      )}
      {action ? (
        <div
          ref={panel}
          tabIndex={-1}
          className="bg-soft scroll-mt-24 scroll-mb-6 space-y-3 rounded-xl p-4 outline-none"
        >
          <h3 className="font-medium">{operations[action.operation][0]}</h3>
          <p className="text-body text-sm">{operations[action.operation][2]}</p>
          <p className="text-sm">
            Estimated gas reserve ·{" "}
            <span className="font-mono">{money(action.preview.feeReserveEvm)}</span>
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => {
                manage(action.operation, true);
              }}
              loading={!!busy}
              loadingLabel={busy}
            >
              {operations[action.operation][1]}
            </Button>
            <Button variant="ghost" disabled={!!busy} onClick={dismissAction}>
              Back
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {order.actions.map(({ method }) => (
            <Button
              key={method}
              variant={method === "cancel" ? "secondary" : "primary"}
              disabled={!!busy}
              onClick={() => {
                manage(method);
              }}
            >
              {operations[method][0]}
            </Button>
          ))}
          <Button
            variant="ghost"
            size="sm"
            loading={!!busy}
            loadingLabel={busy}
            onClick={() => {
              manage();
            }}
          >
            Refresh order
          </Button>
        </div>
      )}
    </div>
  );
}
