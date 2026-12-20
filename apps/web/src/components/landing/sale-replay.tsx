"use client";
import { useEffect, useState } from "react";
import Image from "next/image";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { frames, ledger } from "./screens/example-data";
const steps = [
  [
    "Follow Ada’s link",
    "The buyer pays 20 for lunch and confirms pickup. Offer A reserves 2 for Ada.",
  ],
  [
    "Another order is still open.",
    "The same buyer tries Tobi’s link. Offer B has 10 available, but this wallet already has a reward on hold at Campus Kitchen.",
  ],
  [
    "Return the first order",
    "The shop issues a full refund during the 60-second return window. The buyer can withdraw 20 and Ada’s 2 goes back to offer A.",
  ],
  [
    "Buy through Tobi",
    "The buyer withdraws the refund, pays 20 again and confirms pickup. After 60 seconds, the order is finalized. The shop gets a credit of 20 and Tobi gets 2.",
  ],
  [
    "This shop already rewarded your first purchase.",
    "The buyer tries Ada’s link again. Offer A still has 10, but this wallet already earned the shop a kept referral. No one is charged.",
  ],
  [
    "One reward paid",
    "The shop and Tobi withdraw their credits separately. The two offers have 18 left between them.",
  ],
] as const;

export function SaleReplay() {
  const [step, select] = useState(0);
  const [playing, play] = useState(false);
  const last = frames.length - 1;
  function move(next: number) {
    play(false);
    select(Math.max(0, Math.min(last, next)));
  }
  useEffect(() => {
    if (!playing || step === last) return;
    const timer = setTimeout(() => {
      select(step + 1);
      if (step + 1 === last) play(false);
    }, 6500);
    return () => {
      clearTimeout(timer);
    };
  }, [playing, step, last]);
  const frame = frames[step],
    description = steps[step];
  if (!frame || !description) return null;
  return (
    <Card>
      <div
        className="space-y-5"
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") move(step - 1);
          if (event.key === "ArrowRight") move(step + 1);
        }}
      >
        <div className="flex items-center gap-4">
          <Image
            src="/demo/products/jollof.webp"
            width={700}
            height={561}
            priority
            className="h-auto w-20 sm:w-28"
            alt="Jollof rice, grilled chicken and plantain"
          />
          <div>
            <h2 className="text-lg font-medium">{ledger.offers[0]?.item}</h2>
            <p className="text-muted text-sm">
              20 units · 2 per first kept order · Buyer {ledger.orders[0]?.buyer}
            </p>
          </div>
        </div>
        <div aria-live="polite" className="space-y-3">
          <p className="text-muted text-sm">
            Step {step + 1} of {frames.length} · {new Date(frame.at * 1000).toUTCString()}
          </p>
          <h2 className="font-display text-2xl font-medium">{description[0]}</h2>
          <p className="text-body max-w-3xl">{description[1]}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {["A · Ada", "B · Tobi"].map((label, i) => (
              <div key={label} className="bg-soft rounded-xl p-4">
                <b>Offer {label}</b>
                <p className="mt-1">
                  {frame.available[i]} available · {frame.reserved[i]} reserved
                </p>
              </div>
            ))}
          </div>
          <p className="text-muted text-sm">
            Contract balance · {frame.balance} units · Block {frame.height}
          </p>
          {frame.transaction ? (
            <code className="block text-xs select-all break-all">{frame.transaction}</code>
          ) : (
            <p className="text-muted text-sm">Eligibility check only · No transaction</p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            disabled={!step}
            onClick={() => {
              move(step - 1);
            }}
          >
            Back
          </Button>
          <Button
            variant="secondary"
            onClick={() => {
              if (step === last) select(0);
              play(!playing);
            }}
          >
            {step === last ? "Replay" : playing ? "Pause" : "Play"}
          </Button>
          {step === last ? (
            <Button asChild>
              <a href="#receipts">Receipts</a>
            </Button>
          ) : (
            <Button
              onClick={() => {
                move(step + 1);
              }}
            >
              Next
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}
