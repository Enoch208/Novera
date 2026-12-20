"use client";
import { useState, useEffect } from "react";
import { toHex } from "viem";
import {
  comparisonResult,
  comparisonStatement,
  walletProofInput,
  type WalletProofInput,
} from "@novera/protocol";
import { ProductPage } from "@/components/product/page";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { routes } from "@/lib/routes";
import { walletAddress, short } from "@/lib/settlement/offer";
import {
  assertWallet,
  browserWallet,
  checkComparison,
  request,
  CheckoutIssue,
  switchNetwork,
} from "@/lib/settlement/wallet";
import { explain } from "@/lib/settlement/errors";
import { useHub } from "./hub";

type First = { pair: string; proof: WalletProofInput; expires: number };
const verdict = {
  same: "Both Hub lookups returned the same ID. Repeat independently before drawing conclusions about linked wallets.",
  different:
    "Hub returned different IDs. These wallets would have separate first-sale rewards under both rules.",
  unverified: "No match established. An identity-required checkout would pause here.",
};
export function IdentityCheck() {
  const app = useHub()?.app;
  const [first, keep] = useState<First | null>(null);
  const [result, setResult] = useState<ReturnType<typeof comparisonResult.parse> | null>(null);
  const [busy, wait] = useState(false);
  const [consent, agree] = useState(false);
  const [error, tell] = useState("");
  const [wrong, change] = useState(false);
  useEffect(() => {
    if (!first) return;
    const clear = () => {
      keep(null);
      agree(false);
    };
    const timer = setTimeout(
      () => {
        clear();
        tell("The five minutes expired. Start again with wallet A.");
      },
      Math.max(first.expires - Date.now(), 0),
    );
    window.addEventListener("pagehide", clear);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pagehide", clear);
    };
  }, [first]);
  function reset() {
    keep(null);
    tell("");
    setResult(null);
    agree(false);
    change(false);
  }
  async function sign() {
    if (busy || !consent || !app) return;
    wait(true);
    tell("");
    let submitted = false;
    try {
      if (window.location.origin !== app.origin) throw new CheckoutIssue("INVALID_ORIGIN");
      if (wrong) {
        await switchNetwork();
        change(false);
      }
      const provider = browserWallet();
      const accounts = await provider.request({ method: "eth_requestAccounts" });
      const address = walletAddress.parse(Array.isArray(accounts) ? accounts[0] : null);
      if (first?.proof.address === address) {
        tell(
          "Wallet A is still selected. Switch the connected account in your wallet, then try B again.",
        );
        return;
      }
      await assertWallet(provider, address);
      const pair = first?.pair ?? crypto.randomUUID();
      const wallet = { address, chainId: app.chainId };
      const { nonce, message, expires } = checkComparison(
        await request("identity/challenge", { consent: "lookup", body: { wallet, pair } }),
        app,
        address,
        comparisonStatement(pair),
      );
      await assertWallet(provider, address);
      const signature = await provider.request({
        method: "personal_sign",
        params: [toHex(message), address],
      });
      await assertWallet(provider, address);
      const proof = walletProofInput.parse({ ...wallet, nonce, signature });
      if (!first) {
        keep({ pair, proof, expires });
        return;
      }
      if (Date.now() > first.expires) return;
      submitted = true;
      const data = await request("identity/compare", {
        consent: "lookup",
        body: { pair, first: first.proof, second: proof, consent: true },
      });
      setResult(comparisonResult.parse(data));
    } catch (err) {
      change(err instanceof CheckoutIssue && err.message === "WRONG_CHAIN");
      tell(
        submitted
          ? "The comparison could not be verified. Start again with two fresh signatures."
          : explain(err, true),
      );
    } finally {
      if (submitted) {
        keep(null);
        agree(false);
      }
      wait(false);
    }
  }
  return (
    <ProductPage
      title="One ME ID or two?"
      description="Compare two wallets on ME Hub testnet. No payment or sign-in."
      breadcrumbs={[{ label: "Referral rewards", href: routes.rewards }]}
    >
      <Card className="max-w-xl space-y-5">
        <Badge tone="ink">ME Hub · Chain 400</Badge>
        {result ? (
          <div className="space-y-3" role="status">
            <h2 className="font-display text-2xl font-medium">
              {result.relation === "same"
                ? "Matching records"
                : result.relation === "different"
                  ? "Two identities"
                  : "Check inconclusive"}
            </h2>
            <p>
              Wallet A · {result.first} · Wallet B · {result.second}
            </p>
            <p className="text-body">{verdict[result.relation]}</p>
            <p className="text-subtle text-sm">Checked {result.checkedAt} · Read only</p>
            <Button variant="secondary" onClick={reset}>
              Check again
            </Button>
          </div>
        ) : !app ? (
          <p>Hub checks are offline. Try again when the checkout service is available.</p>
        ) : (
          <>
            <div aria-live="polite" className="space-y-2">
              <h2 className="font-display text-2xl font-medium">
                {first ? "Switch to wallet B" : "Start with wallet A"}
              </h2>
              <p className="text-body">
                {first
                  ? "Wallet A signed (" +
                    short(first.proof.address) +
                    "). Select the other account in your wallet without refreshing this tab."
                  : "Sign one message per wallet within five minutes. Keep this tab open while you switch accounts."}
              </p>
            </div>
            {!first && (
              <Checkbox
                checked={consent}
                disabled={busy}
                onCheckedChange={agree}
                label="I control both wallets and agree to compare them."
                description="Novera queries Hub after both signatures. The result omits addresses and IDs. No comparison is saved."
              />
            )}
            <div className="flex flex-wrap gap-2">
              <Button disabled={busy || !consent} onClick={() => void sign()}>
                {busy
                  ? "Checking…"
                  : wrong
                    ? "Switch network"
                    : first
                      ? "Sign with B and compare"
                      : "Sign with wallet A"}
              </Button>
              {first && (
                <Button disabled={busy} variant="secondary" onClick={reset}>
                  Start over
                </Button>
              )}
            </div>
            {error && (
              <p role="alert" className="text-sm">
                {error}
              </p>
            )}
          </>
        )}
      </Card>
      <div className="max-w-xl space-y-3 text-sm text-body">
        <p>
          The SDK describes a main account and one derived sub-account. Two independent wallets may
          have different IDs even if you control both.
        </p>
        <a className="text-ink underline underline-offset-4" href={routes.replay}>
          See how a duplicate reward is handled
        </a>
      </div>
    </ProductPage>
  );
}
