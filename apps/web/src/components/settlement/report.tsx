"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { assertWallet, browserWallet, type Session } from "@/lib/settlement/wallet";
import { useHub } from "./hub";
import { Field } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { KeyValue } from "@/components/ui/key-value";
import { Card } from "@/components/ui/card";
import { money, short, when } from "@/lib/settlement/offer";
import { campaignRates } from "@/lib/settlement/report";
import type { Overview } from "@/lib/settlement/dashboard";

function Summary({ data }: { data: Overview }) {
  const [choice, choose] = useState(data.campaigns[0]?.campaignId);
  const offer = data.campaigns.find((c) => c.campaignId === choice);
  if (!offer) return null;
  const { metrics: m, activity } = offer;
  const { perOrder, perUnit } = campaignRates(offer);
  return (
    <>
      {data.campaigns.length > 1 ? (
        <Field label="Offer">
          <Select
            value={choice}
            onValueChange={choose}
            options={data.campaigns.map((c) => ({
              value: c.campaignId,
              label: (
                <span
                  className="flex max-w-[min(56vw,24rem)] items-center gap-2"
                  title={c.item ?? "Offer"}
                >
                  <span className="min-w-0 truncate">{c.item ?? "Offer"}</span>
                  <span className="text-muted shrink-0 font-mono text-xs">
                    {short(c.campaignId)}
                  </span>
                </span>
              ),
            }))}
          />
        </Field>
      ) : (
        <h2 className="font-display text-2xl font-medium">{offer.item ?? "Offer"}</h2>
      )}
      <p className="text-muted">
        ME Hub testnet · Blocks {offer.fundedAtBlock}–{data.block}
        <br />
        Through {when(data.timestamp)}
      </p>
      <KeyValue
        className="bg-soft rounded-xl px-4 py-1"
        items={[
          {
            key: "kept",
            label: "Kept orders",
            value: String(offer.kept) + " of " + String(m.paid) + " paid",
            mono: true,
          },
          { key: "sales", label: "Kept sales", value: money(m.retainedSales), mono: true },
          { key: "rewards", label: "Rewards earned", value: money(m.rewardSpend), mono: true },
          { key: "cost", label: "Reward per kept order", value: perOrder, mono: true },
          { key: "ratio", label: "Sales per reward unit", value: perUnit, mono: true },
        ]}
      />
      <p className="text-muted">
        Only finalized sales count toward these rates. Reward spend excludes fees and other costs.
      </p>
      <details>
        <summary className="cursor-pointer font-medium">Activity and withdrawals</summary>
        <KeyValue
          items={[
            {
              key: "started",
              label: "Opt-in checkout starts",
              value: activity
                ? String(activity.optInStarts) + " of " + String(activity.optInOpens) + " visits"
                : "—",
            },
            { key: "pickup", label: "Picked up", value: m.pickedUp },
            { key: "cancel", label: "Cancelled", value: m.cancelled },
            { key: "expired", label: "Missed pickup", value: m.expired },
            { key: "refunded", label: "Refunded after pickup", value: m.refunded },
            { key: "refund", label: "Refunds withdrawn", value: m.buyerWithdrawals },
            { key: "sales", label: "Sales withdrawn", value: m.sellerWithdrawals },
            { key: "reward", label: "Rewards withdrawn", value: m.rewardWithdrawals },
          ].map((row) => ({ ...row, mono: true }))}
        />
        <p className="text-muted">
          Each opted-in wallet counts once per offer. Checking eligibility counts a visit. Choosing
          Pay counts a start. Payments and withdrawals require confirmed transactions.
        </p>
      </details>
    </>
  );
}

export function MerchantReport({ session, data }: { session: Session; data: Overview }) {
  const [busy, loading] = useState(false);
  const [failed, report] = useState(false);
  const hub = useHub();
  async function download() {
    if (busy || !hub?.app || location.origin !== hub.app.origin) return;
    loading(true);
    report(false);
    try {
      const wallet = browserWallet();
      await assertWallet(wallet, session.address);
      const result = await fetch("/api/settlement/me/settlement.csv", {
        cache: "no-store",
        redirect: "error",
        credentials: "same-origin",
        referrerPolicy: "origin",
        headers: { "X-CSRF-Token": session.csrfToken },
        signal: AbortSignal.timeout(30000),
      });
      if (!result.ok || !result.headers.get("content-type")?.startsWith("text/csv"))
        throw Error("Report unavailable");
      const file = await result.blob();
      await assertWallet(wallet, session.address);
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = "novera-testnet-campaigns.csv";
      link.click();
      setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 1500);
    } catch {
      report(true);
    } finally {
      loading(false);
    }
  }
  return (
    <details className="text-body text-sm">
      <summary className="cursor-pointer font-medium">Campaign report</summary>
      <Card className="mt-3 max-w-xl space-y-4">
        <Summary data={data} />
        <p className="border-line border-t pt-4 text-muted">
          The CSV covers all offers in EVM base units. It excludes wallet addresses and pickup
          notes.
        </p>
        {failed && (
          <p role="alert">The report couldn’t be verified. Reconnect your wallet and try again.</p>
        )}
        <Button
          size="sm"
          variant="secondary"
          loading={busy}
          loadingLabel="Preparing report"
          onClick={() => {
            void download();
          }}
        >
          Download CSV
        </Button>
      </Card>
    </details>
  );
}
