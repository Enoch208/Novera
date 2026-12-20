"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { assertWallet, browserWallet, type Session } from "@/lib/settlement/wallet";
import { useHub } from "./hub";

export function MerchantReport({ session }: { session: Session }) {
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
      <div className="mt-3 max-w-xl space-y-3">
        <p>
          Download confirmed sales, refunds, rewards and opt-in checkout counts for all your offers.
          Amounts use EVM base units. Buyer and referrer addresses stay out of this report.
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
      </div>
    </details>
  );
}
