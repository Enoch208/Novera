"use client";
import { useEffect, useState } from "react";
import {
  Wallet01Icon,
  CheckmarkCircle02Icon,
  Coins01Icon,
  CheckListIcon,
} from "@hugeicons/core-free-icons";
import { Timeline, type TimelineItem } from "@/components/ui/timeline";
import { CopyField } from "@/components/ui/copy-field";
import { Button } from "@/components/ui/button";
import { money, when, type Deployment } from "@/lib/settlement/offer";
import { loadOrderHistory, type OrderEvent } from "@/lib/settlement/history";
import type { BuyerOrder } from "@/lib/settlement/status";
import type { Session } from "@/lib/settlement/wallet";

type Props = { app: Deployment; session: Session; order: BuyerOrder };
type History = Awaited<ReturnType<typeof loadOrderHistory>>;
const recipient = {
  buyerRefund: "Buyer refund",
  saleProceeds: "Shop proceeds",
  referralReward: "Referral reward",
};
const outcomes = {
  cancelled: "Order cancelled",
  expired: "Pickup expired",
  refunded: "Refund approved",
  finalized: "Sale finalized",
  paid: "Paid",
  holding: "Pickup confirmed",
};

function reference(label: string, transaction: string) {
  return (
    <CopyField
      label={"Copy " + label + " transaction"}
      value={transaction}
      copiedMessage="Transaction hash copied"
    />
  );
}

function rows(data: History, order: BuyerOrder): TimelineItem[] {
  function describe(event: OrderEvent): Pick<TimelineItem, "title" | "icon" | "tone" | "body"> {
    switch (event.name) {
      case "OrderPaid":
        return {
          title: "Payment confirmed",
          icon: Coins01Icon,
          tone: "ink",
          body:
            money(order.price) +
            " paid" +
            (order.reward ? " · " + money(order.reward) + " reserved" : ""),
        };
      case "PickupConfirmed":
        return { title: "Pickup confirmed", icon: CheckListIcon, tone: "sky" };
      case "OrderResolved":
        return {
          title: outcomes[order.status],
          icon: CheckmarkCircle02Icon,
          tone: order.status === "finalized" ? "lime" : "pink",
          body: order.credits.map((c) => (
            <p key={c.kind}>
              {recipient[c.kind]} · {money(c.amount)} credited
            </p>
          )),
        };
      default:
        return {
          title: (event.kind ? recipient[event.kind] : "Credit") + " withdrawn",
          icon: Wallet01Icon,
          tone: "lime",
        };
    }
  }
  // Issued credits belong to the settlement transaction. Render its hash once.
  return data.timeline
    .filter((e) => e.name !== "CreditIssued")
    .map((event) => {
      const info = describe(event);
      const issued = data.timeline.filter(
        (e) =>
          event.name === "OrderResolved" &&
          e.name === "CreditIssued" &&
          e.transaction === event.transaction,
      );
      const indexes = [...issued, event].map((e) => e.logIndex);
      const label =
        event.name === "OrderPaid"
          ? "Payment"
          : event.name === "PickupConfirmed"
            ? "Pickup"
            : event.kind
              ? recipient[event.kind] + " withdrawal"
              : "Settlement";
      return {
        ...info,
        key: event.transaction + "-" + String(event.logIndex),
        time: (
          <time dateTime={new Date(Number(event.timestamp) * 1000).toISOString()}>
            {when(event.timestamp)}
          </time>
        ),
        meta: (
          <div className="mt-1 space-y-1">
            <p className="tabular-nums">
              Block {event.block} · {indexes.length > 1 ? "Logs " : "Log "}
              {indexes.join(", ")}
            </p>
            {reference(label, event.transaction)}
          </div>
        ),
      };
    });
}

function Verified({ app, session, order }: Props) {
  const [data, set] = useState<History | null>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let current = true;
    void loadOrderHistory(app, session, order).then(
      (result) => {
        if (current) set(result);
      },
      () => {
        if (current) set(null);
      },
    );
    return () => {
      current = false;
    };
  }, [app, session, order, attempt]);
  if (data === undefined)
    return (
      <p role="status" className="text-muted text-sm">
        Checking block times…
      </p>
    );
  if (!data)
    return (
      <div className="space-y-3 text-sm">
        <p role="alert">
          We couldn’t match the latest history. Refresh the order if it changed. These hashes are
          from the last order check.
        </p>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            set(undefined);
            retry((n) => n + 1);
          }}
        >
          Retry history
        </Button>
        {(
          [
            ["Payment", order.payment],
            ["Pickup", order.pickup],
            ["Settlement", order.resolution],
            ...order.credits.map((c) => [recipient[c.kind] + " withdrawal", c.withdrawn] as const),
          ] as const
        ).map(
          ([label, proof]) =>
            proof && (
              <div key={label}>
                <p className="text-muted mb-1">{label}</p>
                {reference(label, proof.transaction)}
              </div>
            ),
        )}
      </div>
    );
  return (
    <div className="space-y-3">
      <p className="text-muted text-sm">
        Verified through block {data.confirmedThrough} · {app.mode === "meId" ? "ME ID" : "Wallet"}{" "}
        eligibility
      </p>
      <Timeline label="Verified order history" items={rows(data, order)} />
    </div>
  );
}
export function OrderHistory(props: Props) {
  const [open, toggle] = useState(false);
  return (
    <details
      onToggle={(e) => {
        toggle(e.currentTarget.open);
      }}
    >
      <summary className="cursor-pointer text-sm font-medium">Transaction history</summary>
      {open && (
        <div className="mt-4">
          <Verified
            key={[
              props.session.address,
              props.order.orderId,
              props.order.payment.transaction,
              props.order.pickup?.transaction,
              props.order.resolution?.transaction,
              ...props.order.credits.map((c) => c.withdrawn?.transaction),
            ].join(":")}
            {...props}
          />
        </div>
      )}
    </details>
  );
}
