"use client";

import { useOrderUpdates } from "./use-order-updates";
import { useHub } from "./hub";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { hash, type Deployment, type Intent } from "@/lib/settlement/offer";
import {
  assertWallet,
  browserWallet,
  CheckoutIssue,
  rejected,
  request,
  send,
  signIn,
  switchNetwork,
  type Session,
  type Wallet,
} from "@/lib/settlement/wallet";
import { prepare, enroll, preflight, requireMatch, type Review } from "@/lib/settlement/payment";
import {
  confirmedRecord,
  type Position,
  clearAttempt,
  reconcile,
  resumeAttempt,
  saveAttempt,
  storageKey,
  type Attempt,
  type Update,
  type Success,
} from "@/lib/settlement/status";
import { refundCredit, reviewAction, type ActionReview } from "@/lib/settlement/actions";
import { explain } from "@/lib/settlement/errors";

type Context = { session: Session; wallet: Wallet; review: Review };
type Result = Success | { type: "link"; url: string };
const subscribe = () => () => undefined;
export function useCheckout(
  app: Deployment | null,
  intent: Intent | null,
  existing?: { session: Session; position: Position; initial: Success },
) {
  const hub = useHub();
  const code = intent?.kind === "pay" ? intent.code : undefined;
  const key = app
    ? existing
      ? storageKey(app) +
        ":" +
        existing.session.address +
        ":" +
        existing.position.operation +
        ":" +
        existing.position.id
      : storageKey(app, code)
    : "";
  const ready = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  const [pending, setPending] = useState<Attempt | null>(null);
  const [result, setResult] = useState<Result | undefined>(() =>
    existing && !resumeAttempt(key)?.action ? existing.initial : undefined,
  );
  const [context, setContext] = useState<Context>();
  const [action, setAction] = useState<ActionReview>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  const [issue, setIssue] = useState("");
  const [analytics, shareActivity] = useState(false);
  const [consent, agree] = useState(false);
  const guard = useRef(false);
  const generation = useRef(0);
  const retryKey = useRef("");
  const saved =
    ready && app && !result && intent?.kind !== "enroll"
      ? (pending ?? (context ? null : resumeAttempt(key)))
      : null;
  const needsConsent = app?.mode === "meId" && !saved;
  const me = app?.mode === "meId";
  useOrderUpdates(
    app,
    existing?.session ?? hub?.session,
    !busy && !action && !message && result?.type === "paid" ? result.order : undefined,
    setResult,
  );

  useEffect(() => {
    const reset = () => {
      generation.current++;
      guard.current = false;
      setContext(undefined);
      setAction(undefined);
      setResult(undefined);
      setBusy("");
      setIssue("ACCOUNT_CHANGED");
      setMessage("The wallet or network changed. Check the selected account before continuing.");
      agree(false);
      shareActivity(false);
      retryKey.current = "";
    };
    if (!context && !result && !pending) return;
    let wallet: Wallet | undefined;
    try {
      wallet = browserWallet();
    } catch {
      return;
    }
    wallet.on?.("accountsChanged", reset);
    wallet.on?.("chainChanged", reset);
    return () => {
      wallet.removeListener?.("accountsChanged", reset);
      wallet.removeListener?.("chainChanged", reset);
    };
  }, [context, result, pending]);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );

  function problem(error: unknown) {
    setMessage(explain(error, me));
    setIssue(error instanceof CheckoutIssue ? error.message : "");
  }
  async function run(fn: (valid: () => boolean) => Promise<void>) {
    if (guard.current) return;
    guard.current = true;
    const current = generation.current;
    const valid = () => current === generation.current;
    setMessage("");
    setIssue("");
    try {
      await fn(valid);
    } catch (error) {
      if (!valid()) return;
      if (error instanceof CheckoutIssue && error.message === "REVERTED") {
        clearAttempt(key);
        setPending(null);
      }
      if (error instanceof CheckoutIssue && error.message === "ACTION_REVERTED") {
        const receipt = resumeAttempt(key);
        if (existing) {
          clearAttempt(key);
          setResult(existing.initial);
        } else if (receipt?.action) saveAttempt(key, { ...receipt, action: undefined });
        setPending(null);
      }
      if (!rejected(error)) {
        setAction(undefined);
        setContext(undefined);
        retryKey.current = "";
      }
      problem(error);
    } finally {
      if (valid()) {
        guard.current = false;
        setBusy("");
      }
    }
  }

  async function check(
    record: Attempt,
    session: Session,
    valid: () => boolean,
    withBudget = false,
  ) {
    if (!app) return;
    setBusy("Checking confirmations");
    for (let i = 0; i < 12 && valid(); i++) {
      const confirmed = await reconcile(app, record, session, code, withBudget, existing?.position);
      if (!valid()) return;
      if (confirmed) {
        const hash =
          confirmed.type === "funded"
            ? confirmed.campaign.fundingReceipt.transaction
            : confirmed.order.payment.transaction;
        if (existing) clearAttempt(key);
        else saveAttempt(key, { ...record, hash, confirmed: true, action: undefined });
        setAction(undefined);
        setPending(null);
        setResult(confirmed);
        return;
      }
      if (i < 11) await new Promise((resolve) => setTimeout(resolve, 3000));
    }
    if (valid())
      setMessage(
        "Confirmation is taking longer than usual. Check the status before taking any other action.",
      );
  }

  function begin() {
    void run(async (valid) => {
      if (!app || !ready || (needsConsent && !consent)) return;
      if (issue === "WRONG_CHAIN") {
        setBusy("Switching network");
        await switchNetwork();
        return;
      }
      const wallet = browserWallet();
      setBusy("Connecting wallet");
      const session = await signIn(app, wallet, saved?.wallet);
      if (!valid()) return;
      hub?.remember(session);
      if (saved) {
        await check(saved, session, valid);
        return;
      }
      if (!intent) return;
      retryKey.current ||= crypto.randomUUID();
      if (intent.kind === "enroll") {
        setBusy("Creating your link");
        const url = await enroll(intent.offer, app, session, retryKey.current);
        if (valid()) setResult({ type: "link", url });
        return;
      }
      setBusy(intent.kind === "fund" ? "Checking funding" : "Checking eligibility");
      if (intent.kind === "pay" && analytics) {
        // Only count a signed-in visitor who explicitly opted in and chose checkout.
        // Activity is independent of payment approval and never blocks eligibility.
        const path = "referrals/" + intent.code + "/activity";
        for (const event of ["open", "checkoutStarted"]) {
          void request(path, {
            csrf: session.csrfToken,
            body: { event, consent: true },
            key: retryKey.current + "-" + event,
          }).catch(() => undefined);
        }
      }
      const review = await prepare(intent, app, session, retryKey.current);
      await assertWallet(wallet, session.address);
      if (valid()) setContext({ review, session, wallet });
    });
  }

  function approve() {
    if (
      !app ||
      !context ||
      !intent ||
      intent.kind === "enroll" ||
      saved ||
      (needsConsent && !consent)
    )
      return;
    const { session, wallet, review } = context;
    void run(async (valid) => {
      setBusy("Checking terms");
      await assertWallet(wallet, session.address);
      const latest = await preflight(intent, app, session, review.id);
      requireMatch(latest.preview.transaction.data === review.preview.transaction.data);
      if (!valid()) return;
      if (BigInt(latest.preview.feeReserveEvm) > BigInt(review.preview.feeReserveEvm)) {
        setContext({ ...context, review: latest });
        problem(new CheckoutIssue("FEE_CHANGED"));
        return;
      }
      const tx = latest.preview.transaction;
      await assertWallet(wallet, session.address);
      if (!valid()) return;
      const record: Attempt = {
        id: latest.id,
        operation: intent.kind,
        wallet: session.address,
        contract: app.contract,
        value: tx.value,
        deadline: latest.preview.deadline,
      };
      // Establish the recovery reference before leaving the browser. Cancellation
      // is definitive only when the wallet explicitly returns user rejection.
      saveAttempt(key, record);
      setBusy("Waiting for your wallet");
      let sent;
      try {
        sent = hash.parse(await send(wallet, tx));
      } catch (error) {
        if (rejected(error)) clearAttempt(key);
        else if (valid()) setPending(record);
        throw error;
      }
      const submitted = { ...record, hash: sent };
      saveAttempt(key, submitted);
      if (!valid()) return;
      setContext(undefined);
      setPending(submitted);
      await check(submitted, session, valid);
    });
  }
  function manage(operation?: Update, approve = false, allocation?: ActionReview["id"]) {
    if (!app || !result || result.type === "link") return;
    const buyer = result.type === "paid";
    const id = buyer ? result.order.orderId : result.campaign.campaignId;
    const owner = existing?.session.address ?? (buyer ? result.order.buyer : result.campaign.owner);
    void run(async (valid) => {
      const receipt =
        resumeAttempt(key) ?? (existing ? confirmedRecord(result, app, existing.session) : null);
      requireMatch(receipt && receipt.confirmed && receipt.id === id && !receipt.action);
      setBusy(buyer ? "Checking order" : "Checking budget");
      const wallet = browserWallet();
      const session = await signIn(app, wallet, owner);
      if (!valid()) return;
      if (!operation) return check(receipt, session, valid, !buyer);
      const latest = await reviewAction(app, result, operation, session, allocation);
      await assertWallet(wallet, session.address);
      if (!valid()) return;
      if (!approve) {
        setAction(latest);
        return;
      }
      requireMatch(
        action &&
          action.operation === operation &&
          action.preview.transaction.data === latest.preview.transaction.data,
      );
      if (BigInt(latest.preview.feeReserveEvm) > BigInt(action.preview.feeReserveEvm)) {
        setAction(latest);
        problem(new CheckoutIssue("FEE_CHANGED"));
        return;
      }
      const next = {
        operation,
        id: latest.id,
        prior: buyer ? undefined : result.budget?.reclaimed,
      };
      const record = { ...receipt, action: next };
      saveAttempt(key, record);
      setBusy("Waiting for your wallet");
      let sent;
      try {
        sent = hash.parse(await send(wallet, latest.preview.transaction));
      } catch (error) {
        if (rejected(error)) {
          if (existing) clearAttempt(key);
          else saveAttempt(key, receipt);
        } else if (valid()) {
          setResult(undefined);
          setPending(record);
        }
        throw error;
      }
      const submitted = { ...receipt, action: { ...next, hash: sent } };
      saveAttempt(key, submitted);
      if (!valid()) return;
      setAction(undefined);
      setResult(undefined);
      setPending(submitted);
      await check(submitted, session, valid);
    });
  }
  function dismissAction() {
    setAction(undefined);
    setMessage("");
    setIssue("");
  }
  // Start at the public terms again. Keep the old order in the wallet's
  // history and never clear an unresolved or different submission.
  function reviewAgain() {
    if (
      intent?.kind !== "pay" ||
      result?.type !== "paid" ||
      guard.current ||
      action ||
      !refundCredit(result.order)?.withdrawn
    )
      return;
    const record = resumeAttempt(key);
    if (
      record &&
      (record.operation !== "pay" ||
        !record.confirmed ||
        record.action ||
        record.id !== result.order.orderId ||
        record.hash !== result.order.payment.transaction ||
        record.wallet !== result.order.buyer ||
        record.contract !== result.order.contract)
    ) {
      problem(new CheckoutIssue("TRANSACTION_MISMATCH"));
      return;
    }
    clearAttempt(key);
    window.location.replace("/r/" + encodeURIComponent(intent.code));
  }
  function reset() {
    if (result?.type === "funded" || saved?.confirmed) clearAttempt(key);
    generation.current++;
    guard.current = false;
    setContext(undefined);
    setIssue("");
    setMessage("");
    setResult(undefined);
    setPending(null);
    setBusy("");
    agree(false);
    retryKey.current = "";
  }
  return {
    busy,
    ready,
    issue,
    message,
    needsConsent,
    analytics,
    shareActivity,
    consent,
    agree,
    begin,
    approve,
    manage,
    action,
    dismissAction,
    reviewAgain,
    context,
    saved,
    result,
    reset,
  };
}
