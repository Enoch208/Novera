"use client";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CopyField } from "@/components/ui/copy-field";
import { Badge } from "@/components/ui/badge";
import { money, short, when, type Deployment } from "@/lib/settlement/offer";
import { Outcome } from "./outcome";
import type { useCheckout } from "./use-checkout";

export function CheckoutPanel({
  flow,
  app,
  kind,
  available = true,
}: {
  flow: ReturnType<typeof useCheckout>;
  app: Deployment;
  kind: "pay" | "fund" | "enroll";
  available?: boolean;
}) {
  const { issue, message, consent, agree, context, busy, saved, result, ready, needsConsent } =
    flow;
  const merchant = kind === "fund";
  if (result) return <Outcome result={result} origin={app.origin} />;
  if (!available && !saved) return null;
  const review = saved ? undefined : context?.review;
  const label =
    issue === "WRONG_CHAIN"
      ? "Switch to ME Hub"
      : saved
        ? "Check status"
        : review
          ? (merchant ? "Fund offer · " : "Pay ") + money(review.preview.transaction.value)
          : merchant
            ? "Connect and review fees"
            : kind === "enroll"
              ? "Get my link"
              : "Check eligibility";
  return (
    <section className="space-y-4">
      {saved ? (
        <div className="space-y-2" role="status">
          <Badge dot tone="amber">
            {merchant ? "Funding" : "Payment"} awaiting confirmation
          </Badge>
          <p className="text-body text-sm">
            Check the original transaction with wallet {short(saved.wallet)}. Don’t send another{" "}
            {merchant ? "deposit" : "payment"} while the result is unknown.
          </p>
          {saved.hash && (
            <CopyField
              value={saved.hash}
              label="Copy submitted transaction"
              copiedMessage="Transaction hash copied"
            />
          )}
        </div>
      ) : review ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Badge tone="lime" dot>
              {merchant ? "Ready to fund" : "Eligible"}
            </Badge>
            <span className="font-mono text-sm">{short(review.preview.transaction.from)}</span>
          </div>
          <dl className="bg-soft divide-line divide-y rounded-xl px-4 text-sm">
            {[
              [merchant ? "Reward deposit" : "Order price", review.preview.transaction.value],
              ["Estimated gas reserve", review.preview.feeReserveEvm],
              ["Required balance", review.preview.requiredBalanceEvm],
            ].map(([key, value]) => (
              <div key={key} className="flex flex-wrap justify-between gap-1 py-3">
                <dt>{key}</dt>
                <dd className="font-mono tabular-nums">{money(value ?? "0")}</dd>
              </div>
            ))}
          </dl>
          <p className="text-muted text-sm">
            Approve by {when(review.preview.deadline)}. Your wallet shows the final network fee.
          </p>
          {merchant && <p className="text-muted text-sm">Offer ends {when(review.endsAt)}.</p>}
        </div>
      ) : (
        <p className="text-body text-sm">
          {kind === "enroll"
            ? "Sign in with the wallet that will receive the reward. Creating a link is free."
            : "Sign in with your wallet to " +
              (merchant ? "check the deposit and gas." : "check eligibility and gas.") +
              " You’ll approve the transaction separately."}
        </p>
      )}
      {needsConsent && (
        <Checkbox
          checked={consent}
          onCheckedChange={agree}
          disabled={!!busy || !!review}
          label="Allow an ME ID check"
          description="Novera checks linked wallets to enforce one referral reward per person at this shop. Your ME ID stays private."
        />
      )}
      {message && (
        <p role="alert" className="text-body text-sm">
          {message}
        </p>
      )}
      {issue === "NO_WALLET" && (
        <CopyField
          value={location.href}
          label="Copy page link"
          copiedMessage="Link copied"
          mono={false}
        />
      )}
      <Button
        block
        className="sm:w-auto"
        disabled={!ready || (needsConsent && !consent)}
        loading={!!busy}
        loadingLabel={busy}
        onClick={review && issue !== "WRONG_CHAIN" ? flow.approve : flow.begin}
      >
        {label}
      </Button>
      <details className="text-muted text-sm">
        <summary className="cursor-pointer">ME Hub testnet · Chain {app.chainId}</summary>
        <div className="mt-2 space-y-2">
          <p>Amounts are in umec, the smallest unit of test MEC. No real funds.</p>
          <CopyField
            value={app.contract}
            label="Copy settlement contract"
            copiedMessage="Contract copied"
          />
        </div>
      </details>
    </section>
  );
}
