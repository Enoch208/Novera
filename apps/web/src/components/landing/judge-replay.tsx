"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Tabs, TabList, TabPanel } from "@/components/ui/tabs";
import { routes } from "@/lib/routes";
import { SaleReplay } from "./sale-replay";
import type { Replay } from "@/lib/settlement/replay";
import check from "../../../../api/scripts/me/policy-check.json";

const tabs = [
  { value: "sale", label: "Hub sale" },
  { value: "wallets", label: "Two wallets" },
] as const;
const steps = [
  [
    "Wallet A pays through Ada",
    "Try wallet B",
    "Offer A holds one reward. Tobi recommends a second offer from the same shop.",
  ],
  [
    "Wallet B tries Tobi’s link",
    "Refund A",
    "Both offers have room. A second wallet can reserve another reward under the wallet rule. The shared identity already has one on hold.",
  ],
  [
    "The shop refunds wallet A",
    "Settle B",
    "We cancel B’s extra order in the wallet run first. Refunding A releases its reward in both runs. B can now buy again.",
  ],
  [
    "Wallet B keeps the order",
    "Try A again",
    "B pays through Tobi. After pickup and the return window, Tobi earns the reward.",
  ],
  [
    "Wallet A tries again",
    "Start over",
    "The wallet rule still treats A as new. With one shared identity, settlement uses up the first-sale reward across this shop’s offers.",
  ],
] as const;

function PolicyCheck() {
  const [index, set] = useState(0);
  const [title, next, detail] = steps[index] ?? steps[0];
  return (
    <Card as="section" className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Badge tone="amber">Local contract test</Badge>
        <span className="text-muted text-sm">Step {index + 1} of 5</span>
      </div>
      <p className="text-body text-sm">
        Two real test signers. We assign them one identity for this test. Hub hasn’t verified that
        pairing.
      </p>
      <div className="space-y-4" aria-live="polite" aria-atomic="true">
        <h2 className="font-display text-2xl font-medium">{title}</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          {check.results.map((row) => {
            const outcome = [
              row.first === 1 ? "A reserved" : "No reservation",
              row.secondPayment === "success" ? "B accepted" : "B rejected",
              row.afterRefund === 0 ? "Released" : "Still held",
              row.secondFinal === 3 ? "B settled" : "Pending",
              row.firstAfterSettlement === 3 ? "A blocked" : "A eligible",
            ][index];
            return (
              <div
                key={row.mode}
                className="bg-soft flex flex-wrap items-center justify-between gap-2 rounded-xl px-4 py-4"
              >
                <span className="text-sm">
                  {row.mode === "wallet" ? "Wallet only" : "Shared identity"}
                </span>
                <Badge tone={index === 1 || index === 4 ? (row.sameTag ? "lime" : "amber") : "ink"}>
                  {outcome}
                </Badge>
              </div>
            );
          })}
        </div>
        <p className="text-body max-w-2xl">{detail}</p>
      </div>
      <div className="flex gap-2">
        <Button
          variant="secondary"
          disabled={!index}
          onClick={() => {
            set(index - 1);
          }}
        >
          Back
        </Button>
        <Button
          onClick={() => {
            set((index + 1) % steps.length);
          }}
        >
          {next}
        </Button>
      </div>
      <details className="text-body max-w-2xl space-y-3 text-sm">
        <summary className="text-ink cursor-pointer font-medium">
          What changes across shops?
        </summary>
        <p>
          Imagine using wallet A for both offers. A counter on each offer would let A reserve twice.
          Both shop-wide policies block the second reservation. This is a comparison model.
        </p>
        <p>
          Another shop has a separate limit. Even after settlement, A can qualify for a referral
          there. Run the other-merchant test in <code>OrderBook.t.sol</code> to check it.
        </p>
      </details>
      <details className="text-body max-w-2xl space-y-3 text-sm">
        <summary className="text-ink cursor-pointer font-medium">Verify the two policies</summary>
        <p>
          Run <code>pnpm check:policies</code> with Foundry installed. It deploys both contracts to
          Anvil and checks the results shown here. This replay sends no payments.
        </p>
        <p>
          In identity mode Novera checks an active ME ID through the SDK and signs a shop-specific
          tag. The contract enforces that tag. Hub’s documented binding pairs a main account with
          one derived sub-account sharing a key.
        </p>
        <a
          href="https://docs.mec.me/docs/development-guides/developer-guide/js-sdk/"
          rel="noreferrer"
          target="_blank"
          className="inline-block underline underline-offset-4"
        >
          Read the ME SDK guide
        </a>
      </details>
      {process.env.NEXT_PUBLIC_EVIDENCE_ONLY === "1" ? (
        <p className="text-muted text-sm">
          For a consent-based Hub check, start the local checkout server and open{" "}
          <code>/earn/identity</code>.
        </p>
      ) : (
        <a
          href={routes.identity}
          className="text-ink inline-block text-sm font-medium underline underline-offset-4"
        >
          Check your own wallets on ME Hub
        </a>
      )}
    </Card>
  );
}

export function JudgeReplay({ replay }: { replay: Replay }) {
  const [tab, select] = useState<"sale" | "wallets">("sale");
  return (
    <Tabs values={["sale", "wallets"] as const} value={tab} onValueChange={select}>
      <TabList items={tabs} value={tab} label="Compare reward policies" />
      <TabPanel value="sale">
        <SaleReplay replay={replay} />
      </TabPanel>
      <TabPanel value="wallets">
        <PolicyCheck />
      </TabPanel>
    </Tabs>
  );
}
