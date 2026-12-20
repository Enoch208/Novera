"use client";
import { useLayoutEffect, useRef } from "react";
import { PageLink } from "@/components/product/page";
import { routeTo, routes } from "@/lib/routes";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CopyField } from "@/components/ui/copy-field";
import { Badge } from "@/components/ui/badge";
import { money, short, when, type Deployment } from "@/lib/settlement/offer";
import { MerchantBudget } from "./merchant-budget";
import { useOrderWindow } from "./use-order-window";
import { BuyerControls } from "./buyer-controls";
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
  const { stale } = useOrderWindow(result?.type === "paid" ? result.order : undefined);
  const merchant = kind === "fund";
  const panel = useRef<HTMLElement>(null);
  const review = saved ? undefined : context?.review;
  const repeat =
    kind === "pay" && !saved && (issue === "REWARD_PENDING" || issue === "REWARD_ALREADY_EARNED");
  const handoff = issue === "NO_WALLET" && !saved && kind !== "fund";
  const stage =
    repeat || handoff
      ? "recovery"
      : result?.type === "funded" && result.budget
        ? "budget"
        : (result?.type ?? (saved ? "saved" : review ? "review" : "start"));
  useLayoutEffect(() => {
    const node = panel.current;
    if (!node || stage === "start" || stage === "budget") return;
    node.focus({ preventScroll: true });
    if (stage === "review" || stage === "recovery") {
      node.scrollIntoView({ block: "nearest", behavior: "instant" });
    } else {
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  }, [stage]);
  if (result)
    return (
      <section ref={panel} tabIndex={-1} className="space-y-4 outline-none">
        <Outcome stale={stale} result={result} origin={app.origin} />
        {result.type === "funded" && <MerchantBudget flow={flow} budget={result.budget} />}
        {result.type === "paid" && (
          <BuyerControls available={available} stale={stale} order={result.order} flow={flow} />
        )}
        {!flow.busy && !flow.action && result.type !== "funded" && (
          <PageLink
            href={result.type === "paid" ? routeTo.order(result.order.orderId) : routes.rewards}
          >
            {result.type === "paid" ? "View order" : "My rewards"}
          </PageLink>
        )}
      </section>
    );
  if (!available && !saved) return null;
  if (repeat || handoff)
    return (
      <section
        ref={panel}
        tabIndex={-1}
        className="bg-soft scroll-mt-24 space-y-3 rounded-xl p-4 text-sm outline-none"
      >
        {repeat ? (
          <>
            <p role="status" className="font-medium">
              {message}
            </p>
            <p className="text-body">
              No new payment was requested.
              {app.mode === "meId" && " Use the wallet that paid to see the original order."}
            </p>
            <PageLink href={routes.orders}>View your orders</PageLink>
          </>
        ) : (
          <>
            <p role="status" className="font-medium">
              Open in your wallet browser
            </p>
            <p className="text-body">
              Copy this link and paste it into the browser in your wallet app. You can review the
              same offer there.
            </p>
            <CopyField
              value={app.origin + window.location.pathname}
              label="Copy page link"
              copiedMessage="Link copied"
              mono={false}
            />
            <Button
              variant="secondary"
              size="sm"
              loading={!!busy}
              loadingLabel={busy}
              onClick={flow.begin}
            >
              Try again
            </Button>
          </>
        )}
      </section>
    );
  const submitted = saved?.action ? saved.action.hash : saved?.hash;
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
    <section
      ref={panel}
      tabIndex={-1}
      className="scroll-mt-24 scroll-mb-24 lg:scroll-mb-6 space-y-4 outline-none"
    >
      {saved ? (
        <div className="space-y-2" role="status">
          <Badge dot tone={saved.confirmed && !saved.action ? "ink" : "amber"}>
            {saved.action
              ? merchant
                ? "Offer update pending"
                : "Order update pending"
              : saved.confirmed
                ? merchant
                  ? "Previous offer"
                  : "Previous order"
                : (merchant ? "Funding" : "Payment") + " awaiting confirmation"}
          </Badge>
          <p className="text-body text-sm">
            {saved.confirmed
              ? "Reconnect " + short(saved.wallet) + " to view the latest receipt."
              : "Check the original transaction with wallet " +
                short(saved.wallet) +
                ". Don’t send another " +
                (merchant ? "deposit" : "payment") +
                " while the result is unknown."}
          </p>
          {submitted && (
            <CopyField
              value={submitted}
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
            {(
              [
                [merchant ? "Reward deposit" : "Order price", review.preview.transaction.value],
                ["Estimated gas reserve", review.preview.feeReserveEvm],
                ["Required balance", review.preview.requiredBalanceEvm],
              ] as const
            ).map(([key, value]) => (
              <div key={key} className="flex flex-wrap justify-between gap-1 py-3">
                <dt>{key}</dt>
                <dd className="font-mono tabular-nums">{money(value)}</dd>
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
          value={app.origin + window.location.pathname}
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
        <summary className="cursor-pointer">
          {kind === "pay" && !saved && !review
            ? "Network and privacy"
            : "ME Hub testnet · Chain " + String(app.chainId)}
        </summary>
        <div className="mt-2 space-y-2">
          <p>
            ME Hub testnet · Chain {app.chainId}. Amounts are in umec, the smallest unit of test
            MEC.
          </p>
          {kind === "pay" && !saved && !review && (
            <Checkbox
              label="Share checkout activity"
              checked={flow.analytics}
              disabled={!!busy}
              onCheckedChange={flow.shareActivity}
              description="Optional. Checking eligibility counts a visit. Choosing Pay counts a checkout start, even if you decline in your wallet."
            />
          )}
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
