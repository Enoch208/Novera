"use client";
import { useLayoutEffect, useState } from "react";
import { PageLink, ProductPage } from "@/components/product/page";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { routes } from "@/lib/routes";
import { ledger } from "@/components/landing/screens/example-data";

import type { Deployment } from "@/lib/settlement/offer";
import { CheckoutPanel } from "./checkout-panel";
import { useCheckout } from "./use-checkout";

const sample = ledger.offers[0];
const initial = {
  item: sample?.item ?? "",
  pickup: sample?.pickupNote ?? "",
  price: 20,
  reward: 2,
  slots: 5,
  hours: 24,
  pickupMinutes: 15,
  holdSeconds: 60,
};
const fields = [
  ["price", "Price (umec)"],
  ["reward", "Reward (umec)"],
  ["slots", "Number of rewards"],
  ["hours", "Offer duration (hours)"],
  ["pickupMinutes", "Pickup window (minutes)"],
  ["holdSeconds", "Return window (seconds)"],
] as const;
export function MerchantForm({ app }: { app: Deployment | null }) {
  const [review, setReview] = useState<typeof initial | null>(null);
  const [error, report] = useState("");
  const draft = review
    ? {
        ...review,
        mode: app?.mode ?? "wallet",
        status: "draft" as const,
        deposit: review.reward * review.slots,
      }
    : null;
  const flow = useCheckout(app, draft ? { kind: "fund", draft } : null);
  const recovering = !!flow.saved || !!flow.result;
  const active = !!review || recovering;
  useLayoutEffect(() => {
    if (review) window.scrollTo({ top: 0, behavior: "instant" });
  }, [review]);
  return (
    <ProductPage
      title={
        flow.result
          ? flow.result.type === "funded" && flow.result.campaign.closed
            ? "Closed offer"
            : "Offer funded"
          : flow.saved
            ? "Funding status"
            : review
              ? "Review funding"
              : "Create an offer"
      }
      description={
        (app ? "ME Hub testnet" : "Local draft") +
        " · One reward per " +
        (app?.mode === "meId" ? "ME ID" : "wallet") +
        " across all your offers · No real funds"
      }
      actions={<PageLink href={routes.replay}>Watch a sale</PageLink>}
    >
      <Card className="max-w-3xl space-y-4">
        <form
          hidden={active}
          onSubmit={(event) => {
            event.preventDefault();
            const values = new FormData(event.currentTarget);
            const draft = { ...initial };
            for (const [key] of fields) draft[key] = Number(values.get(key));
            for (const key of ["item", "pickup"] as const) {
              const value = values.get(key);
              if (typeof value !== "string" || !value.trim()) {
                report("Enter an item and pickup instructions.");
                return;
              }
              draft[key] = value.trim();
            }
            if (draft.reward >= draft.price) {
              report("Set a reward below the order price.");
              return;
            }
            report("");
            setReview(draft);
          }}
        >
          <div className="space-y-5">
            <Field label="Item">
              <Input name="item" required maxLength={120} defaultValue={initial.item} />
            </Field>
            <Field label="Pickup instructions">
              <Input name="pickup" required maxLength={160} defaultValue={initial.pickup} />
            </Field>
            <div className="grid gap-4 sm:grid-cols-3">
              {fields.map(([key, label]) => (
                <Field label={label} key={key}>
                  <Input
                    type="number"
                    min="1"
                    step="1"
                    max="1000000"
                    required
                    name={key}
                    defaultValue={initial[key]}
                  />
                </Field>
              ))}
            </div>
            <p className="text-body text-sm">
              Payment starts the pickup window. The return window starts when the buyer confirms
              pickup.
            </p>
            {error && <p role="alert">{error}</p>}
            <Button type="submit">Review funding</Button>
          </div>
        </form>
        {recovering && app && <CheckoutPanel flow={flow} app={app} kind="fund" />}
        {((flow.result?.type === "funded" && !flow.action) ||
          (flow.saved?.confirmed && !flow.saved.action)) && (
          <Button
            variant="secondary"
            size="sm"
            disabled={!!flow.busy}
            onClick={() => {
              flow.reset();
              setReview(null);
              window.scrollTo({ top: 0, behavior: "instant" });
            }}
          >
            Create another offer
          </Button>
        )}
        {review && !recovering && (
          <div className="space-y-4 [overflow-wrap:anywhere]">
            <h2 className="text-xl font-medium">{review.item}</h2>
            <p>{review.pickup}</p>
            <p>
              {review.price} umec per order · {review.reward} umec per first kept sale ·{" "}
              {review.price - review.reward} umec left before gas and costs
            </p>
            <p>
              Open for {review.hours} hours · {review.pickupMinutes} minutes to collect ·{" "}
              {review.holdSeconds} seconds for returns
            </p>
            <div className="bg-soft rounded-xl p-4">
              <b>Deposit and maximum reward spend · {review.slots * review.reward} umec</b>
              <p>
                {review.slots} rewards × {review.reward} umec. Network gas is separate.
              </p>
            </div>
            {app ? (
              <CheckoutPanel flow={flow} app={app} kind="fund" />
            ) : (
              <p role="status" className="text-body text-sm">
                Funding is temporarily unavailable. Save your draft and try again later.
              </p>
            )}
            <div className="border-line flex flex-wrap items-center gap-2 border-t pt-4">
              <Button
                variant="secondary"
                size="sm"
                disabled={!!flow.busy}
                onClick={() => {
                  flow.reset();
                  setReview(null);
                }}
              >
                Edit offer
              </Button>
              <Button asChild variant="ghost" size="sm">
                <a
                  download="novera-offer.json"
                  href={
                    "data:application/json;charset=utf-8," +
                    encodeURIComponent(JSON.stringify(draft, null, 2))
                  }
                >
                  Download draft
                </a>
              </Button>
            </div>
          </div>
        )}
      </Card>
    </ProductPage>
  );
}
