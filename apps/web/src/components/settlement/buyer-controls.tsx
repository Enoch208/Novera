"use client";

import { Button } from "@/components/ui/button";
import { CopyField } from "@/components/ui/copy-field";
import { refundCredit } from "@/lib/settlement/actions";
import { money, when } from "@/lib/settlement/offer";
import type { BuyerOrder } from "@/lib/settlement/status";
import type { useCheckout } from "./use-checkout";

import { ActionReview, operations } from "./action-review";
export function BuyerControls({
  available,
  stale,
  order,
  flow,
}: {
  available: boolean;
  stale: boolean;
  order: BuyerOrder;
  flow: ReturnType<typeof useCheckout>;
}) {
  const { busy, action, message, manage } = flow;
  const refund = refundCredit(order);
  const latest = refund?.withdrawn ?? order.resolution ?? order.pickup;
  return (
    <div className="border-line space-y-3 border-t pt-4">
      {!stale &&
        !order.actions.some((a) => a.method === "expirePickup") &&
        order.readyAt &&
        order.status === "paid" && <p className="font-medium">Ready for pickup</p>}
      {!stale && order.status === "holding" && order.pickup && (
        <p className="text-body text-sm">
          Pickup confirmed. The return window{" "}
          {order.actions.some((a) => a.method === "finalize") ? "closed" : "closes"} at{" "}
          {when(order.pickup.unlockAt)}.{" "}
          {order.actions.some((a) => a.method === "finalize")
            ? "Anyone can finalize the sale and pay the network fee."
            : "After that, anyone can finalize the sale. This page checks for updates."}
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
      {stale && (
        <p role="status" className="text-muted text-sm">
          Refresh the order to check the deadline on ME Hub.
        </p>
      )}
      {action && !stale ? (
        <ActionReview flow={flow} />
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {!stale &&
            order.actions.map(({ method }) => (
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
          {refund?.withdrawn && available ? (
            <Button size="sm" variant="secondary" disabled={!!busy} onClick={flow.reviewAgain}>
              Review offer again
            </Button>
          ) : (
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
          )}
        </div>
      )}
    </div>
  );
}
