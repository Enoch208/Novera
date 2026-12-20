"use client";
import { useEffect } from "react";
import { useOrderWindow } from "./use-order-window";
import { ProductPage } from "@/components/product/page";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { CopyField } from "@/components/ui/copy-field";
import { Button } from "@/components/ui/button";
import { KeyValue } from "@/components/ui/key-value";
import { routes, routeTo } from "@/lib/routes";
import { duration, money, short, when, type Deployment } from "@/lib/settlement/offer";
import {
  readPosition,
  type Position,
  type Success,
  type BuyerOrder,
} from "@/lib/settlement/status";
import type { Session } from "@/lib/settlement/wallet";
import { PrivatePage, useHubNavigation } from "./hub";
import { Resource } from "./resource";
import { useCheckout } from "./use-checkout";
import { ActionReview, operations } from "./action-review";
import { CheckoutPanel } from "./checkout-panel";
import { OrderHistory } from "./order-history";
import { OrderTools } from "./private-receipt";
import { MerchantBudget } from "./merchant-budget";
import { ShareLink } from "./outcome";

function OfferTerms({
  campaign: c,
}: {
  campaign: Extract<Success, { type: "funded" }>["campaign"];
}) {
  const slots = BigInt(c.deposit) / BigInt(c.reward);
  return (
    <details name="funding">
      <summary className="cursor-pointer text-sm font-medium">Offer terms</summary>
      <KeyValue
        items={[
          { key: "price", label: "Order price", value: money(c.price), mono: true },
          { key: "reward", label: "Reward per kept order", value: money(c.reward), mono: true },
          { key: "slots", label: "Rewards funded", value: String(slots), mono: true },
          { key: "pickup", label: "Pickup window", value: duration(c.pickupSeconds) },
          { key: "return", label: "Return window", value: duration(c.holdSeconds) },
          { key: "end", label: "Offer deadline", value: when(c.endsAt) },
        ]}
      />
      {c.pickupNote && (
        <p className="text-body text-sm [overflow-wrap:anywhere]">
          <span className="text-ink font-medium">Pickup · </span>
          {c.pickupNote}
        </p>
      )}
    </details>
  );
}

function Countdown({ remaining }: { remaining: number }) {
  if (!remaining)
    return <span role="status">Refresh the order to check the deadline on ME Hub.</span>;
  const min = Math.floor(remaining / 60);
  return (
    <span className="tabular-nums">
      About {min > 0 ? String(min) + "m " : ""}
      {remaining % 60}s left
    </span>
  );
}

type Flow = ReturnType<typeof useCheckout>;
const status = {
  paid: "Paid",
  holding: "Pickup confirmed",
  cancelled: "Cancelled",
  expired: "Pickup expired",
  finalized: "Finalized",
  refunded: "Refunded",
};
const names = {
  buyerRefund: "Buyer refund",
  saleProceeds: "Shop proceeds",
  referralReward: "Referral reward",
};
function OrderDetail({
  app,
  session,
  flow,
  order,
  refresh,
}: {
  app: Deployment;
  session: Session;
  flow: Flow;
  order: BuyerOrder;
  refresh: () => void;
}) {
  const seller = order.seller === session.address;
  const buyer = order.buyer === session.address;
  const { deadline, ended, remaining, stale } = useOrderWindow(order, true);
  const parent = seller
    ? { label: "Merchant overview", href: routes.merchant }
    : buyer
      ? { label: "Your orders", href: routes.orders }
      : { label: "Referral rewards", href: routes.rewards };
  const showSection = useHubNavigation()?.showSection;
  const path = routeTo.order(order.orderId);
  useEffect(() => {
    showSection?.({ path, parent: parent.href });
    return () => {
      showSection?.(null);
    };
  }, [showSection, path, parent.href]);
  const step = order.resolution ? 3 : order.pickup ? 2 : 1;
  const ready = order.status === "paid" && order.readyAt && !ended && !stale;
  const label = ready ? "Ready for pickup" : status[order.status];
  return (
    <ProductPage
      title={order.item ?? "Order details"}
      description={"Order " + short(order.orderId) + " · Step " + String(step) + " of 3"}
      breadcrumbs={[parent]}
      actions={
        <Button
          variant="secondary"
          size="sm"
          disabled={!!flow.busy || (!!flow.action && !stale)}
          onClick={refresh}
        >
          Refresh order
        </Button>
      }
    >
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:gap-6">
        <Card className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-2xl font-medium">{money(order.price)} paid</h2>
            <Badge
              tone={
                order.resolution
                  ? order.status === "finalized"
                    ? "lime"
                    : "pink"
                  : ready
                    ? "lime"
                    : "amber"
              }
              dot
            >
              {label}
            </Badge>
          </div>
          {deadline && (
            <div className="bg-soft space-y-1 rounded-xl p-4">
              <p className="font-medium">
                {order.status === "paid"
                  ? ended
                    ? "Pickup ended"
                    : "Collect by"
                  : ended
                    ? "Returns ended"
                    : "Return by"}{" "}
                {when(deadline)}
              </p>
              {!ended && (
                <p className="text-muted text-sm">
                  <Countdown remaining={remaining ?? 0} />
                </p>
              )}
              {order.status === "paid" && !ended && !stale && order.pickupNote && (
                <p className="text-body text-sm [overflow-wrap:anywhere]">{order.pickupNote}</p>
              )}
            </div>
          )}
          {order.status === "paid" && buyer && !ended && !stale && (
            <p className="text-body text-sm">
              Confirm only when you have the item. After pickup, only the shop can issue a refund
              during the return window.
            </p>
          )}
          {order.status === "holding" && !ended && !stale && (
            <p className="text-body text-sm">
              The shop can still issue a full refund. After the deadline, anyone can finalize the
              sale. This page checks for updates.
            </p>
          )}
          {order.status === "holding" && ended && (
            <p role="status" className="text-body text-sm">
              The sale still needs a transaction. Anyone can finalize it and pay the network fee.
            </p>
          )}
          {order.credits.map((c) => (
            <div key={c.allocationId} className="bg-soft space-y-1 rounded-xl p-3 text-sm">
              <div className="flex flex-wrap justify-between gap-1 font-medium">
                <span>{names[c.kind]}</span>
                <span className="font-mono">{money(c.amount)}</span>
              </div>
              <p className="text-muted">
                {c.withdrawn
                  ? "Withdrawn"
                  : c.payee === session.address
                    ? "Available to withdraw"
                    : "Credited"}
              </p>
            </div>
          ))}
          {flow.message && (
            <p role="alert" className="text-sm">
              {flow.message}
            </p>
          )}
          {stale ? (
            flow.busy && (
              <p role="status" className="text-muted text-sm">
                {flow.busy}
              </p>
            )
          ) : flow.action ? (
            <ActionReview flow={flow} />
          ) : (
            <>
              <div className="flex flex-wrap gap-2 empty:hidden">
                {order.actions.map(({ method }) => (
                  <Button
                    key={method}
                    disabled={!!flow.busy}
                    variant={method === "cancel" ? "secondary" : "primary"}
                    onClick={() => {
                      flow.manage(method);
                    }}
                  >
                    {method === "withdraw" && !buyer
                      ? seller
                        ? "Withdraw proceeds"
                        : "Withdraw reward"
                      : operations[method][0]}
                  </Button>
                ))}
              </div>
              {flow.busy ? (
                <p role="status" className="text-muted text-sm">
                  {flow.busy}
                </p>
              ) : (
                <OrderTools order={order} app={app} session={session} refresh={refresh} />
              )}
            </>
          )}
        </Card>
        <Card className="min-w-0 space-y-3">
          <h2 className="font-display text-2xl font-medium">Payment details</h2>
          <KeyValue
            items={[
              { key: "shop", label: "Shop", value: short(order.seller ?? ""), mono: true },
              {
                key: "referrer",
                label: "Referrer",
                value: short(order.referrer ?? ""),
                mono: true,
              },
              {
                key: "reward",
                label: order.resolution
                  ? order.status === "finalized"
                    ? "Reward earned"
                    : "Reward released"
                  : "Reward reserved",
                value: money(order.reward ?? "0"),
                mono: true,
              },
            ]}
          />
          <OrderHistory app={app} session={session} order={order} />
        </Card>
      </div>
    </ProductPage>
  );
}

function Detail({
  initial,
  app,
  session,
  position,
  refresh,
}: {
  initial: Success;
  app: Deployment;
  session: Session;
  position: Position;
  refresh: () => void;
}) {
  const flow = useCheckout(app, null, { initial, session, position });
  const result = flow.result;
  if (!result || result.type === "link")
    return (
      <ProductPage title="Check transaction">
        <Card className="max-w-xl">
          <CheckoutPanel flow={flow} app={app} kind={position.operation} />
        </Card>
      </ProductPage>
    );
  if (result.type === "paid")
    return (
      <OrderDetail app={app} session={session} flow={flow} order={result.order} refresh={refresh} />
    );
  return (
    <ProductPage
      title={result.campaign.item}
      description={"Offer " + short(position.id)}
      breadcrumbs={[{ label: "Merchant overview", href: routes.merchant }]}
    >
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Card className="min-w-0">
          <MerchantBudget flow={flow} budget={result.budget} standalone />
        </Card>
        <Card className="min-w-0 space-y-4">
          {!result.campaign.closed && !result.campaign.reason && (
            <ShareLink url={app.origin + "/offers/" + position.id} merchant />
          )}
          {!result.campaign.closed && result.campaign.reason && (
            <p className="text-body text-sm">
              {result.campaign.reason === "CAMPAIGN_ENDED"
                ? "This offer expired. Close it to reclaim any available budget."
                : "All rewards are reserved or earned. A cancellation or refund can free up a slot."}
            </p>
          )}
          <OfferTerms campaign={result.campaign} />
          <details name="funding">
            <summary className="cursor-pointer text-sm font-medium">Funding transaction</summary>
            <div className="mt-3">
              <CopyField
                label="Copy funding transaction"
                value={result.campaign.fundingReceipt.transaction}
                copiedMessage="Transaction hash copied"
              />
            </div>
          </details>
        </Card>
      </div>
    </ProductPage>
  );
}
export function PositionPage({ position }: { position: Position }) {
  const title = position.operation === "pay" ? "Order details" : "Manage offer";
  return (
    <PrivatePage
      title={title}
      description={
        position.operation === "pay"
          ? "Sign in with a wallet involved in this order to view its status."
          : "Use the wallet that funded this offer to manage its budget."
      }
    >
      {(app, session) => (
        <Resource key={position.id} title={title} load={() => readPosition(app, session, position)}>
          {(initial, refresh) => (
            <Detail
              initial={initial}
              app={app}
              session={session}
              position={position}
              refresh={refresh}
            />
          )}
        </Resource>
      )}
    </PrivatePage>
  );
}
