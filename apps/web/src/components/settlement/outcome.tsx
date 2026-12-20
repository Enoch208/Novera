"use client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { CopyField } from "@/components/ui/copy-field";
import { money, when } from "@/lib/settlement/offer";
import type { Success } from "@/lib/settlement/status";

export function ShareLink({
  url,
  merchant = false,
  compact = false,
}: {
  url: string;
  merchant?: boolean;
  compact?: boolean;
}) {
  const text = merchant
    ? "Create your own recommendation link for this offer."
    : "See the price and pickup details for this offer.";
  return (
    <div className="space-y-3">
      {!compact && (
        <>
          <h3 className="font-medium">
            {merchant ? "Invite a referrer" : "Your recommendation link"}
          </h3>
          <p className="text-body text-sm">
            {merchant
              ? "Send this invitation to the person recommending your offer. They’ll get their own buyer link after signing in."
              : "Share this link with your buyer. They can review the reward before connecting a wallet."}
          </p>
        </>
      )}
      <CopyField
        value={url}
        label={merchant ? "Copy invitation" : "Copy buyer link"}
        copiedMessage="Link copied"
        mono={false}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild>
          <a
            href={"https://wa.me/?text=" + encodeURIComponent(text + " " + url)}
            rel="noreferrer"
            target="_blank"
          >
            Share on WhatsApp
          </a>
        </Button>
        {!merchant && (
          <>
            <Button variant="secondary" asChild>
              <a href={url}>Preview</a>
            </Button>
            <Button variant="ghost" asChild size="sm">
              <a href={url + "/qr.png"} download="novera-referral.png">
                Download QR
              </a>
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
export function Outcome({
  stale,
  result,
  origin,
}: {
  stale: boolean;
  result: Success | { type: "link"; url: string };
  origin: string;
}) {
  if (result.type === "link") return <ShareLink url={result.url} />;
  const merchant = result.type === "funded";
  const tx = merchant
    ? result.campaign.fundingReceipt.transaction
    : result.order.payment.transaction;
  return (
    <section aria-live="polite" className="space-y-4">
      <Badge tone="lime" dot>
        {merchant ? "Funding confirmed" : "Payment confirmed"}
      </Badge>
      {merchant ? (
        <div>
          <h2 className="font-display text-2xl font-medium [overflow-wrap:anywhere]">
            {result.campaign.item}
          </h2>
          <p className="text-body mt-2 tabular-nums">
            {money(result.campaign.available)} available · {result.campaign.remainingSlots}{" "}
            {result.campaign.remainingSlots === "1" ? "reward" : "rewards"} left
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          <h2 className="font-display text-2xl font-medium [overflow-wrap:anywhere]">
            {money(result.order.price)} paid
          </h2>
          {result.order.status === "paid" ? (
            <>
              <p>
                {result.order.actions.some((a) => a.method === "expirePickup")
                  ? "Pickup ended"
                  : stale
                    ? "Pickup deadline"
                    : "Collect by"}{" "}
                {when(result.order.payment.pickupBy)}.
              </p>
              {!stale && result.order.actions.some((a) => a.method === "confirmPickup") && (
                <p className="text-body text-sm">
                  Confirm pickup only after you receive your item. The return window starts at
                  confirmation.
                </p>
              )}
            </>
          ) : result.order.status === "cancelled" ? (
            <p>Order cancelled</p>
          ) : result.order.status === "expired" ? (
            <p>Pickup expired</p>
          ) : result.order.status === "refunded" ? (
            <p>Refund approved</p>
          ) : null}
        </div>
      )}
      <div className="space-y-1.5">
        <p className="text-muted text-sm">Confirmed transaction</p>
        <CopyField
          value={tx}
          label="Copy confirmed transaction"
          copiedMessage="Transaction hash copied"
        />
      </div>
      {merchant && !result.campaign.closed && !result.campaign.reason && (
        <ShareLink url={origin + "/offers/" + result.campaign.campaignId} merchant />
      )}
    </section>
  );
}
