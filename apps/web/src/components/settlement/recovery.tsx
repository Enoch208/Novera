"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { CopyField } from "@/components/ui/copy-field";
import { Card } from "@/components/ui/card";
import { routeTo } from "@/lib/routes";
import { money, short, when } from "@/lib/settlement/offer";
import {
  checkAttempt,
  loadHistory,
  type CheckedAttempt,
  type HistoryContext,
  type HistoryItem,
} from "@/lib/settlement/recovery";
import { explain } from "@/lib/settlement/errors";
import { CheckoutIssue } from "@/lib/settlement/wallet";
import { useHub } from "./hub";

function description(result: CheckedAttempt) {
  const kind = result.operation === "pay" ? "Payment" : "Deposit";
  switch (result.status) {
    case "confirmed":
      return kind + " confirmed · Checked at block " + result.block + ".";
    case "confirming":
      return (
        "Waiting for confirmations · " +
        String(result.confirmations) +
        " of " +
        String(result.requiredConfirmations) +
        ". Check again before taking any action."
      );
    case "reverted":
      return "The transaction reverted. Network fees may still apply.";
    case "pending":
      return "The wallet submitted this transaction. Wait for confirmation before sending anything else.";
    case "unseen":
      return "No matching transaction found yet. Check your wallet activity before trying again.";
  }
}
function Failure({ error, me }: { error: unknown; me: boolean }) {
  const hub = useHub();
  return (
    <div role="alert" className="space-y-2">
      <p>{explain(error, me)}</p>
      {error instanceof CheckoutIssue &&
        ["SIGN_IN_REQUIRED", "INVALID_CSRF"].includes(error.message) && (
          <Button variant="secondary" size="sm" onClick={hub?.signOut}>
            Return to sign in
          </Button>
        )}
    </div>
  );
}
function Attempt({ context, item }: { context: HistoryContext; item: HistoryItem }) {
  const [checked, setChecked] = useState<CheckedAttempt>();
  const [busy, loading] = useState(false);
  const [error, report] = useState<unknown>();
  const fund = item.operation === "fund";
  const confirmed = checked?.status === "confirmed";
  async function check() {
    if (busy) return;
    loading(true);
    report(undefined);
    setChecked(undefined);
    try {
      setChecked(await checkAttempt(context, item));
    } catch (err) {
      report(err);
    } finally {
      loading(false);
    }
  }
  return (
    <li className="min-w-0 space-y-2 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1 basis-52">
          <p className="font-medium">
            {item.item} ·{" "}
            <span className="font-mono font-normal tabular-nums">{money(item.value)}</span>
          </p>
          <p className="text-muted mt-1 text-xs">
            <span className="font-mono">{short(item.id)}</span>
            {item.deadline && " · Approval deadline " + when(item.deadline)}
          </p>
        </div>
        {confirmed ? (
          <Button asChild variant="secondary" size="sm">
            <Link href={fund ? routeTo.manageOffer(item.id) : routeTo.order(item.id)}>
              {fund ? "Manage offer" : "View order"}
            </Link>
          </Button>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            loading={busy}
            loadingLabel="Checking"
            onClick={() => {
              void check();
            }}
          >
            Check status
          </Button>
        )}
      </div>
      {checked && <p role="status">{description(checked)}</p>}
      {checked?.hash && (
        <CopyField
          value={checked.hash}
          display={short(checked.hash)}
          label="Copy transaction hash"
          copiedMessage="Transaction hash copied"
        />
      )}
      {confirmed && checked.hash && item.submission && checked.hash !== item.submission.hash && (
        <p className="text-muted">
          The confirmed transaction has a different hash from the one your wallet first returned.
        </p>
      )}
      {error != null && <Failure error={error} me={context.app.mode === "meId"} />}
    </li>
  );
}

function History({ context }: { context: HistoryContext }) {
  const [page, set] = useState<Awaited<ReturnType<typeof loadHistory>>>();
  const [visible, show] = useState(3);
  const [error, report] = useState<unknown>();
  const [busy, loading] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let current = true;
    void loadHistory(context).then(
      (value) => {
        if (current) set(value);
      },
      (error: unknown) => {
        if (current) report(error);
      },
    );
    return () => {
      current = false;
    };
  }, [context, attempt]);
  async function more() {
    if (!page || busy) return;
    if (visible < page.items.length) {
      show(visible + 3);
      return;
    }
    if (!page.next) return;
    loading(true);
    report(undefined);
    try {
      const next = await loadHistory(context, page.next);
      set({ ...next, items: [...page.items, ...next.items] });
      show(page.items.length + 3);
    } catch (error) {
      report(error);
    } finally {
      loading(false);
    }
  }
  return (
    <Card className="mt-3 max-w-2xl space-y-3">
      {error != null && <Failure error={error} me={context.app.mode === "meId"} />}
      {!page ? (
        error != null ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              report(undefined);
              retry(attempt + 1);
            }}
          >
            Try again
          </Button>
        ) : (
          <p role="status">Loading recent attempts…</p>
        )
      ) : page.items.length === 0 ? (
        <p>No attempts found for this wallet.</p>
      ) : (
        <>
          <p className="text-muted">
            Includes requests you may have declined. Checking won’t send a transaction.
          </p>
          <ul className="divide-line divide-y">
            {page.items.slice(0, visible).map((item) => (
              <Attempt context={context} item={item} key={item.id} />
            ))}
          </ul>
          {(visible < page.items.length || page.next) && (
            <Button
              size="sm"
              variant="secondary"
              loading={busy}
              onClick={() => {
                void more();
              }}
            >
              Show more attempts
            </Button>
          )}
        </>
      )}
    </Card>
  );
}
export function Recovery(context: HistoryContext) {
  const [open, toggle] = useState(false);
  return (
    <details
      className="text-body text-sm"
      onToggle={(event) => {
        toggle(event.currentTarget.open);
      }}
    >
      <summary className="cursor-pointer font-medium">
        {context.operation === "fund" ? "Check past deposits" : "Find a payment"}
      </summary>
      {open && <History context={context} />}
    </details>
  );
}
