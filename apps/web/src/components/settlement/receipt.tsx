import {
  CheckmarkCircle02Icon,
  CheckListIcon,
  Coins01Icon,
  Wallet01Icon,
} from "@hugeicons/core-free-icons";
import { type PublicReceiptV1 } from "@novera/protocol";
import { formatUnits } from "viem";
import { ProductPage } from "@/components/product/page";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CopyField } from "@/components/ui/copy-field";
import { KeyValue } from "@/components/ui/key-value";
import { Timeline, type TimelineItem } from "@/components/ui/timeline";
import { routes } from "@/lib/routes";

const outcomes = {
  refunded: "Refunded",
  finalized: "Finalized",
  expired: "Pickup expired",
  cancelled: "Cancelled",
};
const recipients = { buyerRefund: "Buyer", referralReward: "Referrer", saleProceeds: "Shop" };
const payout = {
  buyerRefund: "Buyer refund",
  referralReward: "Referral reward",
  saleProceeds: "Sale proceeds",
};
const money = (value: string) => formatUnits(BigInt(value), 10) + " umec";
const utc = (time: string) =>
  new Date(Number(time) * 1000).toLocaleString("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }) + " UTC";
type Credit = PublicReceiptV1["credits"][number];

function timeline(receipt: PublicReceiptV1): TimelineItem[] {
  let issued = 0;
  const kept = receipt.status === "finalized";
  return receipt.timeline.map((event) => {
    const { transaction, name, block, logIndex, timestamp } = event;
    const base = {
      key: transaction + "-" + String(logIndex),
      time: (
        <time dateTime={new Date(Number(timestamp) * 1000).toISOString()}>{utc(timestamp)}</time>
      ),
      meta: (
        <details className="mt-1">
          <summary className="cursor-pointer text-sm">
            Block {block} · Log {logIndex}
          </summary>
          <p className="my-2 font-mono text-xs">{name}</p>
          <CopyField
            value={transaction}
            label={"Copy " + name + " transaction"}
            copiedMessage="Transaction hash copied"
          />
        </details>
      ),
    };
    if (name === "OrderPaid")
      return {
        ...base,
        title: "Buyer paid " + money(receipt.price),
        body: "The shop reserved " + money(receipt.reward) + " for the referral.",
        icon: Wallet01Icon,
        tone: "amber",
      };
    if (name === "PickupConfirmed")
      return {
        ...base,
        title: "Buyer confirmed pickup",
        body: "The shop could issue a full refund during the return window.",
        icon: CheckListIcon,
        tone: "ink",
      };
    if (name === "OrderResolved")
      return {
        ...base,
        title: kept
          ? "Order finalized"
          : receipt.status === "refunded"
            ? "Shop authorized a refund"
            : outcomes[receipt.status],
        body: kept
          ? "After the return window, anyone could finalize the order."
          : "The reserved reward returned to the offer budget.",
        icon: CheckmarkCircle02Icon,
        tone: kept ? "lime" : "pink",
      };
    const credit: Credit | undefined =
      name === "CreditIssued"
        ? receipt.credits[issued++]
        : receipt.credits.find((c) => c.withdrawn === transaction);
    if (!credit) throw Error("Missing receipt credit");
    const withdrawal = name === "Withdrawal";
    return {
      ...base,
      title: withdrawal
        ? recipients[credit.kind] + " withdrew " + money(credit.amount)
        : payout[credit.kind] + " credited",
      body: withdrawal
        ? "Only the recipient could withdraw this credit."
        : money(credit.amount) + " became available to withdraw.",
      icon: withdrawal ? Wallet01Icon : Coins01Icon,
      tone: withdrawal ? "lime" : "lilac",
    };
  });
}

export function Receipt({ receipt, offer }: { receipt: PublicReceiptV1; offer?: "a" | "b" }) {
  const kept = receipt.status === "finalized";
  const resolution = receipt.timeline.find((event) => event.name === "OrderResolved");
  if (!resolution) throw Error("Missing settlement");
  const policy = receipt.mode === "wallet" ? "One reward per wallet" : "One reward per ME ID";
  const description =
    (offer ? "Recorded offer " + offer.toUpperCase() + " · " : "Shared receipt · ") +
    "ME Hub testnet · No real funds";
  return (
    <ProductPage
      title={kept ? "Sale receipt" : "Refund receipt"}
      description={description}
      breadcrumbs={offer ? [{ label: "Watch a sale", href: routes.replay + "#receipts" }] : []}
      actions={
        <Button asChild variant="secondary">
          <a href="#verify">Verify on ME</a>
        </Button>
      }
    >
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:gap-6">
        <div className="min-w-0 space-y-4">
          <Card className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-2xl font-medium">Payment details</h2>
              <Badge dot tone={kept ? "lime" : "pink"}>
                {outcomes[receipt.status]}
              </Badge>
            </div>
            <KeyValue
              items={[
                { key: "price", label: "Buyer paid", value: money(receipt.price), mono: true },
                {
                  key: "reward",
                  label: kept ? "Reward earned" : "Reward returned",
                  value: money(receipt.reward),
                  mono: true,
                },
                { key: "shop", label: "Shop", value: receipt.seller, mono: true },
                { key: "source", label: "Referrer", value: receipt.referrer, mono: true },
                { key: "rule", label: "Policy", value: policy },
              ]}
            />
            <ul className="bg-soft space-y-4 rounded-xl p-4">
              {receipt.credits.map((c) => (
                <li key={c.kind}>
                  <div className="flex flex-wrap justify-between gap-1.5 text-sm font-medium">
                    <span>{payout[c.kind]}</span>
                    <span className="font-mono tabular-nums [overflow-wrap:anywhere]">
                      {money(c.amount)}
                    </span>
                  </div>
                  <p className="text-muted mt-1 text-sm">
                    {c.withdrawn ? "Withdrawn" : "Available to withdraw"}
                  </p>
                </li>
              ))}
            </ul>
          </Card>
          <Card className="scroll-mt-24 space-y-3" as="section">
            <h2 id="verify" className="font-display scroll-mt-32 text-2xl font-medium">
              Verify on ME
            </h2>
            <p className="text-body text-sm">
              Copy the settlement hash and search for it in the ME Hub testnet explorer. Match the
              contract and the OrderResolved event at log&nbsp;{resolution.logIndex}.
            </p>
            <CopyField
              value={resolution.transaction}
              label="Copy settlement hash"
              copiedMessage="Settlement hash copied"
            />
            <details className="text-sm">
              <summary className="cursor-pointer font-medium">Contract and network</summary>
              <p className="text-muted my-2">ME Hub · Chain {receipt.chainId} · Test MEC</p>
              <CopyField
                value={receipt.contract}
                label="Copy settlement contract"
                copiedMessage="Contract copied"
              />
              {receipt.confirmedThrough && (
                <p className="text-muted mt-2">
                  Confirmed through block {receipt.confirmedThrough}.
                </p>
              )}
            </details>
            <Button asChild size="sm" variant="secondary">
              <a href="https://www.explorer-testnet.me/" target="_blank" rel="noreferrer noopener">
                Open ME explorer<span className="sr-only"> in a new tab</span>
              </a>
            </Button>
          </Card>
        </div>
        <Card className="min-w-0 space-y-5">
          <h2 className="font-display text-2xl font-medium">Order timeline</h2>
          <Timeline label="Order events in block order" items={timeline(receipt)} />
        </Card>
      </div>
    </ProductPage>
  );
}
