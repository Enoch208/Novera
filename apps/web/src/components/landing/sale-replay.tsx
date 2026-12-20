"use client";
import { useEffect, useState } from "react";
import Image from "next/image";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CopyButton } from "@/components/ui/copy-field";
import { LiveCheck } from "@/components/settlement/live-check";
import { RewardFlow } from "@/components/settlement/reward-flow";
import type { Replay } from "@/lib/settlement/replay";

export function SaleReplay({ replay }: { replay: Replay }) {
  const { frames, buyer, price, reward } = replay;
  const [step, select] = useState(0);
  const [mode, setMode] = useState<"manual" | "playing" | "paused">("manual");
  const last = frames.length - 1;
  function move(next: number) {
    setMode("manual");
    select(Math.max(0, Math.min(last, next)));
  }
  useEffect(() => {
    if (mode !== "playing" || step === last) return;
    const timer = setTimeout(() => {
      select(step + 1);
      if (step + 1 === last) setMode("manual");
    }, 4250);
    return () => {
      clearTimeout(timer);
    };
  }, [mode, step, last]);
  const frame = frames[step];
  if (!frame) return null;
  const { hash, timestampUtc, block } = frame.at;
  return (
    <Card as="section">
      <div
        className="flex flex-col gap-5"
        onKeyDown={(event) => {
          if (event.altKey || event.metaKey || event.ctrlKey) return;
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            move(step + (event.key === "ArrowLeft" ? -1 : 1));
          }
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="flex items-center gap-3 sm:gap-4">
            <Image
              src="/demo/products/jollof.webp"
              width={700}
              height={561}
              priority
              className="h-auto w-20 sm:w-28"
              alt="Jollof rice, grilled chicken and plantain"
            />
            <div>
              <h2 className="text-lg font-medium">Jollof &amp; grilled chicken</h2>
              <p className="text-muted text-sm tabular-nums">
                {price} umec · {reward} umec per first kept order
              </p>
            </div>
          </div>
          <LiveCheck />
        </div>
        <div className="order-2 space-y-3 md:order-1" aria-live="polite" aria-atomic="true">
          <p className="text-muted text-sm tabular-nums">
            Step {step + 1} of {frames.length} · {frame.blocked ? "Policy check after " : ""}
            {timestampUtc.slice(11, 19) + " UTC"}
          </p>
          <h2 className="font-display text-2xl font-medium">{frame.title}</h2>
          <p className="text-body max-w-3xl">{frame.detail}</p>
          <RewardFlow frame={frame} step={step} buyer={buyer} paused={mode === "paused"} />
          <div className="text-muted flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm tabular-nums">
            <span>Contract balance · {frame.held} umec</span>
            {frame.blocked ? (
              <span>Simulated refusal · No transaction</span>
            ) : (
              <div className="flex flex-wrap items-center gap-1.5">
                <a className="text-ink underline-offset-4 hover:underline" href={"#tx-" + hash}>
                  Block {block}
                </a>
                <code className="text-xs" title={hash}>
                  {hash.slice(0, 7)}…{hash.slice(-5)}
                </code>
                <CopyButton
                  value={hash}
                  label="Copy transaction hash"
                  copiedMessage="Transaction hash copied"
                />
              </div>
            )}
          </div>
        </div>
        <div
          className="order-1 flex flex-wrap items-center gap-2 md:order-2"
          role="group"
          aria-label="Replay controls"
        >
          <Button
            variant="secondary"
            disabled={step === 0}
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
              setMode(mode === "playing" ? "paused" : "playing");
            }}
          >
            {step === last ? "Replay" : mode === "playing" ? "Pause" : "Play"}
          </Button>
          {step === last ? (
            <Button asChild className="max-sm:px-3">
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
