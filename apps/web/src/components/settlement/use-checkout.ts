"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { hash, type Deployment, type Intent } from "@/lib/settlement/offer";
import {
  assertWallet,
  browserWallet,
  CheckoutIssue,
  rejected,
  send,
  signIn,
  switchNetwork,
  type Session,
  type Wallet,
} from "@/lib/settlement/wallet";
import { prepare, enroll, preflight, requireMatch, type Review } from "@/lib/settlement/payment";
import {
  clearAttempt,
  reconcile,
  resumeAttempt,
  saveAttempt,
  storageKey,
  type Attempt,
  type Success,
} from "@/lib/settlement/status";
import { explain } from "@/lib/settlement/errors";

type Context = { session: Session; wallet: Wallet; review: Review };
type Result = Success | { type: "link"; url: string };
const subscribe = () => () => undefined;
export function useCheckout(app: Deployment | null, intent: Intent | null) {
  const code = intent?.kind === "pay" ? intent.code : undefined;
  const key = app ? storageKey(app, code) : "";
  const ready = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  const [pending, setPending] = useState<Attempt | null>(null);
  const [result, setResult] = useState<Result>();
  const [context, setContext] = useState<Context>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  const [issue, setIssue] = useState("");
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

  useEffect(() => {
    const reset = () => {
      generation.current++;
      guard.current = false;
      setContext(undefined);
      setResult(undefined);
      setBusy("");
      setIssue("ACCOUNT_CHANGED");
      setMessage("The wallet or network changed. Check the selected account before continuing.");
      agree(false);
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
      if (!rejected(error)) {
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

  async function check(record: Attempt, session: Session, valid: () => boolean) {
    if (!app) return;
    setBusy("Checking confirmations");
    for (let i = 0; i < 12 && valid(); i++) {
      const confirmed = await reconcile(app, record, session, code);
      if (!valid()) return;
      if (confirmed) {
        const hash =
          confirmed.type === "funded"
            ? confirmed.campaign.fundingReceipt.transaction
            : confirmed.order.payment.transaction;
        saveAttempt(key, { ...record, hash, confirmed: true });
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
    consent,
    agree,
    begin,
    approve,
    context,
    saved,
    result,
    reset,
  };
}
