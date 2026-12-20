"use client";
import { useState } from "react";
import { PageLink, ProductPage } from "@/components/product/page";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { Button } from "@/components/ui/button";
import { routes } from "@/lib/routes";
import { ledger } from "@/components/landing/screens/example-data";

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
  ["price", "Price (units)"],
  ["reward", "Reward (units)"],
  ["slots", "Number of rewards"],
  ["hours", "Offer duration (hours)"],
  ["pickupMinutes", "Pickup window (minutes)"],
  ["holdSeconds", "Return window (seconds)"],
] as const;
export default function Offer() {
  const [review, setReview] = useState<typeof initial | null>(null);
  const [error, report] = useState("");
  return (
    <ProductPage
      title={review ? "Review funding" : "Create an offer"}
      description="Local draft · One reward per wallet across all your offers · No real funds"
      actions={<PageLink href={routes.replay}>Watch a sale</PageLink>}
    >
      <Card className="max-w-3xl">
        <form
          hidden={!!review}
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
        {review && (
          <div className="space-y-4 break-words">
            <h2 className="text-xl font-medium">{review.item}</h2>
            <p>{review.pickup}</p>
            <p>
              {review.price} units per order · {review.reward} per first kept sale ·{" "}
              {review.price - review.reward} left before gas and costs
            </p>
            <p>
              Open for {review.hours} hours · {review.pickupMinutes} minutes to collect ·{" "}
              {review.holdSeconds} seconds for returns
            </p>
            <div className="bg-soft rounded-xl p-4">
              <b>Deposit and maximum reward spend · {review.slots * review.reward} test units</b>
              <p>
                {review.slots} rewards × {review.reward} units. Network gas is separate.
              </p>
            </div>
            <p className="text-muted text-sm">
              This is a draft. Downloading it does not publish an offer or transfer funds.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                onClick={() => {
                  setReview(null);
                }}
              >
                Edit offer
              </Button>
              <Button asChild>
                <a
                  download="novera-offer.json"
                  href={
                    "data:application/json;charset=utf-8," +
                    encodeURIComponent(
                      JSON.stringify(
                        {
                          ...review,
                          mode: "wallet",
                          status: "draft",
                          deposit: review.slots * review.reward,
                        },
                        null,
                        2,
                      ),
                    )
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
