"use client";
import Link from "next/link";
import { useState } from "react";
import { PageLink, ProductPage } from "@/components/product/page";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { money, short, when } from "@/lib/settlement/offer";
import {
  loadDashboard,
  offerState,
  outstanding,
  type Role,
  type Overview,
  type Row,
} from "@/lib/settlement/dashboard";
import { routes, routeTo } from "@/lib/routes";
import { PrivatePage } from "./hub";
import { Resource } from "./resource";
import { Recovery } from "./recovery";
import { MerchantReport } from "./report";
import { RecommendationLinks } from "./recommendation-links";

const pages: Record<Role, [string, string]> = {
  seller: [
    "Merchant overview",
    "Sign in with the wallet that funded your offers to see balances and manage pickup.",
  ],
  buyer: [
    "Your orders",
    "Use the wallet you paid with to check pickup, review refunds and manage shared receipts.",
  ],
  referrer: [
    "Referral rewards",
    "Use the wallet you recommend with to open your links and withdraw earned rewards.",
  ],
};
const states = {
  paid: "Awaiting pickup",
  holding: "Return window",
  cancelled: "Cancelled",
  expired: "Pickup expired",
  finalized: "Finalized",
  refunded: "Refunded",
};
function status(row: Row, data: Overview) {
  if (row.status === "paid") {
    if (BigInt(row.pickupBy) <= BigInt(data.timestamp)) return "Pickup overdue";
    if (row.readyAt) return "Ready for pickup";
  }
  if (row.status === "holding" && row.unlockAt && BigInt(row.unlockAt) <= BigInt(data.timestamp))
    return "Ready to finalize";
  if (row.payoutStatus) {
    const withdrawn = row.payoutStatus === "withdrawn";
    if (data.role === "referrer") return withdrawn ? "Withdrawn" : "Available";
    if (data.role === "seller") return withdrawn ? "Proceeds withdrawn" : "Proceeds available";
    return withdrawn ? "Refund withdrawn" : "Refund available";
  }
  return states[row.status];
}
function Figures({ items }: { items: readonly (readonly [string, string])[] }) {
  return (
    <dl className="bg-soft grid grid-cols-3 gap-2 rounded-xl px-3 py-3 text-sm">
      {items.map(([label, value]) => (
        <div key={label} className="min-w-0 space-y-1">
          <dt className="text-muted">{label}</dt>
          <dd className="font-mono tabular-nums [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
function OfferBadge({
  offer,
  timestamp,
}: {
  offer: Overview["campaigns"][number];
  timestamp: string;
}) {
  const state = offerState(offer, timestamp);
  return (
    <Badge dot tone={state === "Funded" ? "lime" : state === "Closed" ? "ink" : "amber"}>
      {state}
    </Badge>
  );
}
function Offers({ data }: { data: Overview }) {
  const [count, show] = useState(2);
  if (!data.campaigns.length)
    return (
      <Card className="max-w-xl space-y-3">
        <h2 className="font-display text-2xl font-medium">Your first offer</h2>
        <p className="text-body">
          Choose what to sell and how much to pay for a first sale. You’ll review the deposit before
          funding.
        </p>
        <Button asChild>
          <Link href={routes.offer}>Create an offer</Link>
        </Button>
      </Card>
    );
  return (
    <section
      aria-label="Your offers"
      className={data.campaigns.length === 1 ? "min-w-0" : "grid items-start gap-4 lg:grid-cols-2"}
    >
      {data.campaigns.slice(0, count).map((c) => (
        <Card key={c.campaignId} className="min-w-0 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2
                title={c.item ?? "Offer"}
                className="font-display line-clamp-2 text-2xl font-medium [overflow-wrap:anywhere]"
              >
                {c.item ?? "Offer"}
              </h2>
              <p className="text-muted mt-1 font-mono text-xs">{short(c.campaignId)}</p>
            </div>
            <OfferBadge offer={c} timestamp={data.timestamp} />
          </div>
          <Figures
            items={[
              ["Available", money(c.available)],
              ["Reserved", money(c.reserved)],
              ["Earned", money(c.earned)],
            ]}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-muted text-sm">
              {c.kept} kept · {c.refunded} refunded
            </p>
            {c.item ? (
              <Button asChild size="sm" variant="secondary">
                <Link href={routeTo.manageOffer(c.campaignId)}>Manage offer</Link>
              </Button>
            ) : (
              <span className="text-muted text-sm">Ledger record only</span>
            )}
          </div>
        </Card>
      ))}
      {count < data.campaigns.length && (
        <Button
          className="justify-self-start lg:col-span-2"
          size="sm"
          variant="secondary"
          onClick={() => {
            show(count + 2);
          }}
        >
          Show more offers
        </Button>
      )}
    </section>
  );
}
function Orders({ data }: { data: Overview }) {
  const [count, show] = useState(6);
  const referral = data.role === "referrer";
  if (!data.orders.length)
    return (
      <Card className="space-y-2">
        <h2 className="font-display text-2xl font-medium">
          {referral ? "No referred orders yet" : "No orders yet"}
        </h2>
        <p className="text-body text-sm">
          {referral
            ? "Rewards appear here after a buyer pays through your link."
            : data.role === "seller"
              ? "Your first confirmed order will appear here."
              : "Open a recommendation link to review an offer before paying."}
        </p>
      </Card>
    );
  return (
    <Card className="space-y-2">
      {data.role !== "buyer" && (
        <h2 className="font-display text-2xl font-medium">
          {referral ? "Referred orders" : "Orders"}
        </h2>
      )}
      <ul className="divide-hairline divide-y">
        {data.orders.slice(0, count).map((row) => (
          <li key={row.orderId}>
            <Link
              href={routeTo.order(row.orderId)}
              className="hover:bg-soft -mx-2 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl px-2 py-4"
            >
              <div className="min-w-0 flex-1 basis-44">
                <p
                  title={row.item ?? "Order"}
                  className="line-clamp-2 font-medium [overflow-wrap:anywhere]"
                >
                  {row.item ?? "Order"}
                </p>
                <p className="text-muted mt-1 text-sm">
                  <span className="font-mono">{short(row.orderId)}</span>
                  {row.status === "paid"
                    ? " · Pickup by " + when(row.pickupBy)
                    : row.payoutStatus
                      ? " · " + states[row.status]
                      : ""}
                </p>
              </div>
              <Badge
                dot
                tone={
                  outstanding(row)
                    ? "amber"
                    : row.payoutStatus === "claimable" || row.status === "finalized"
                      ? "lime"
                      : "ink"
                }
              >
                {status(row, data)}
              </Badge>
              <span className="ml-auto font-mono text-sm tabular-nums">
                {money(referral ? (row.rewardStatus === "released" ? "0" : row.reward) : row.price)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {count < data.orders.length && (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            show(count + 6);
          }}
        >
          Show more orders
        </Button>
      )}
    </Card>
  );
}
function MerchantOverview({ data }: { data: Overview }) {
  const offers = <Offers data={data} />;
  const orders = <Orders data={data} />;
  if (data.campaigns.length === 1)
    return (
      <div className="grid items-start gap-4 lg:grid-cols-2">
        {offers}
        {orders}
      </div>
    );
  if (data.orders.some((row) => outstanding(row) || row.payoutStatus === "claimable"))
    return (
      <>
        {orders}
        {offers}
      </>
    );
  return (
    <>
      {offers}
      {data.orders.length > 0 && orders}
    </>
  );
}
export function OverviewPage({ role }: { role: Role }) {
  const [title, description] = pages[role];
  return (
    <PrivatePage title={title} description={description}>
      {(app, session) => {
        const recovery = role !== "referrer" && (
          <Recovery app={app} session={session} operation={role === "seller" ? "fund" : "pay"} />
        );
        return (
          <Resource
            title={title}
            load={() => loadDashboard(app, session, role)}
            fallback={recovery}
          >
            {(data, refresh) => (
              <ProductPage
                title={title}
                description={short(data.wallet) + " · Confirmed at block " + data.block}
                actions={
                  <div className="flex gap-2">
                    <Button variant="ghost" size="sm" onClick={refresh}>
                      Refresh
                    </Button>
                    {role === "seller" && data.campaigns.length > 0 && (
                      <PageLink href={routes.offer}>Create offer</PageLink>
                    )}
                  </div>
                }
              >
                {role === "seller" && <MerchantOverview data={data} />}
                {role === "referrer" && (
                  <>
                    <Figures
                      items={(
                        [
                          ["Pending", "pending"],
                          ["Available", "claimable"],
                          ["Withdrawn", "withdrawn"],
                        ] as const
                      ).map(([label, status]) => [
                        label,
                        money(
                          data.orders.reduce(
                            (total, row) =>
                              total + (row.rewardStatus === status ? BigInt(row.reward) : 0n),
                            0n,
                          ),
                        ),
                      ])}
                    />
                    <RecommendationLinks app={app} session={session} />
                  </>
                )}
                {role !== "seller" && <Orders data={data} />}
                {role === "seller" && data.campaigns.length > 0 && (
                  <MerchantReport session={session} data={data} />
                )}
                {recovery}
              </ProductPage>
            )}
          </Resource>
        );
      }}
    </PrivatePage>
  );
}
