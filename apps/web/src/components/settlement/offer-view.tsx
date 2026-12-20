"use client";
import Image from "next/image";
import { ProductPage } from "@/components/product/page";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  duration,
  money,
  offerPhoto,
  short,
  when,
  type Deployment,
  type OfferTerms,
} from "@/lib/settlement/offer";
import { CheckoutPanel } from "./checkout-panel";
import { useCheckout } from "./use-checkout";

export function OfferView({
  app,
  offer,
  code,
}: {
  app: Deployment;
  offer: OfferTerms;
  code?: string;
}) {
  const buyer = code !== undefined;
  const flow = useCheckout(app, buyer ? { kind: "pay", offer, code } : { kind: "enroll", offer });
  const policy = app.mode === "meId" ? "ME ID" : "wallet";
  const recovery =
    !flow.saved &&
    (flow.issue === "NO_WALLET" ||
      (buyer && ["REWARD_PENDING", "REWARD_ALREADY_EARNED"].includes(flow.issue)));
  const completed = flow.result?.type === "paid";
  const title = buyer
    ? completed
      ? "Your order"
      : "Review your order"
    : flow.result
      ? "Share your link"
      : "Recommend an offer";
  const reward = money(offer.reward);
  const photo = offerPhoto(offer.item);
  return (
    <ProductPage title={title}>
      <Card className="max-w-3xl space-y-5">
        <div className="flex items-center gap-3 sm:gap-4">
          {photo && (
            <Image
              src={photo.src}
              width={photo.width}
              height={photo.height}
              priority
              className="h-auto w-20 sm:w-28"
              alt={photo.alt}
            />
          )}
          <div className="min-w-0">
            <h2 className="text-lg font-medium [overflow-wrap:anywhere]">{offer.item}</h2>
            <p className="text-muted text-sm">
              Shop <span className="font-mono">{short(offer.seller)}</span>
            </p>
          </div>
          {!flow.result && (
            <strong className="ml-auto max-w-[42%] shrink-0 text-right font-mono font-medium tabular-nums [overflow-wrap:anywhere]">
              {money(offer.price)}
            </strong>
          )}
        </div>
        {!recovery && offer.pickupNote && (
          <p className="text-body [overflow-wrap:anywhere]">
            <span className="text-ink font-medium">Pickup · </span>
            {offer.pickupNote}
          </p>
        )}
        {!flow.result &&
          !recovery &&
          !flow.saved &&
          (offer.available ? (
            <div className="space-y-3">
              <div className="bg-soft space-y-1.5 rounded-xl p-4">
                <p className="font-medium">
                  {buyer
                    ? (offer.referrer ?? "The referrer") +
                      " earns " +
                      reward +
                      " if you keep this order."
                    : "Earn " + reward + " per qualifying order."}
                </p>
                <p className="text-body text-sm">
                  One reward per {policy} across this shop’s offers. {offer.remainingSlots}{" "}
                  {offer.remainingSlots === "1" ? "reward" : "rewards"} left.
                </p>
              </div>
              <p className="text-body text-sm">
                {buyer
                  ? "Collect within " +
                    duration(offer.pickupSeconds) +
                    " of paying. You can cancel before confirming pickup. After confirmation, the shop has " +
                    duration(offer.holdSeconds) +
                    " to issue a full refund. Network fees are separate."
                  : "After pickup, the shop has " +
                    duration(offer.holdSeconds) +
                    " to refund the buyer. A refund returns the reward to the offer. You can withdraw your reward once the sale is finalized."}
              </p>
              <p className="text-muted text-sm">Offer ends {when(offer.endsAt)}.</p>
            </div>
          ) : (
            <Badge tone="amber">
              {offer.reason === "CAMPAIGN_ENDED" ? "Offer ended" : "No rewards left"}
            </Badge>
          ))}
        <CheckoutPanel
          flow={flow}
          app={app}
          kind={buyer ? "pay" : "enroll"}
          available={offer.available}
        />
      </Card>
    </ProductPage>
  );
}
