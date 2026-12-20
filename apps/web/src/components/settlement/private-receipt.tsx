"use client";
import { useState } from "react";
import { z } from "zod";
import { referralCode } from "@novera/protocol";
import { Button } from "@/components/ui/button";
import { CopyField } from "@/components/ui/copy-field";
import { Checkbox } from "@/components/ui/checkbox";
import { explain } from "@/lib/settlement/errors";
import { assertWallet, browserWallet, request, type Session } from "@/lib/settlement/wallet";
import { type Deployment, amount } from "@/lib/settlement/offer";
import type { BuyerOrder } from "@/lib/settlement/status";

type Props = { order: BuyerOrder; app: Deployment; session: Session; refresh: () => void };
export function OrderTools({ order, app, session, refresh }: Props) {
  const [busy, loading] = useState(false);
  const [error, report] = useState("");
  const [consent, agree] = useState(false);
  const seller = order.seller === session.address;
  const buyer = order.buyer === session.address;
  const link = buyer && order.publicId ? app.origin + "/proof/" + order.publicId : null;
  async function write(path: "ready" | "proof" | "proof/revoke") {
    if (
      busy ||
      (!seller && path === "ready") ||
      (!buyer && path !== "ready") ||
      (path === "proof" && !consent)
    )
      return;
    loading(true);
    report("");
    try {
      await assertWallet(browserWallet(), session.address);
      const response = await request("orders/" + order.orderId + "/" + path, {
        body: {},
        key: crypto.randomUUID(),
        csrf: session.csrfToken,
      });
      if (path === "ready") z.object({ readyAt: amount }).parse(response);
      else if (path === "proof") z.object({ publicId: referralCode }).parse(response);
      else z.object({ published: z.literal(false) }).parse(response);
      refresh();
    } catch (err) {
      report(explain(err, app.mode === "meId"));
      loading(false);
    }
  }
  const warning = error ? (
    <p role="alert" className="text-sm">
      {error}
    </p>
  ) : null;
  if (
    seller &&
    order.status === "paid" &&
    !order.readyAt &&
    !order.actions.some((a) => a.method === "expirePickup")
  )
    return (
      <div className="space-y-3">
        <Button
          loading={busy}
          loadingLabel="Updating"
          onClick={() => {
            void write("ready");
          }}
        >
          Mark ready for pickup
        </Button>
        <p className="text-muted text-sm">
          Hand over the item before the buyer confirms pickup. Marking it ready won’t release funds.
        </p>
        {warning}
      </div>
    );
  if (!buyer || !order.resolution) return null;
  return (
    <div className="border-line space-y-3 border-t pt-4">
      <h3 className="font-medium">{link ? "Shared receipt" : "Share receipt"}</h3>
      {link ? (
        <>
          <CopyField
            label="Copy receipt link"
            copiedMessage="Receipt link copied"
            value={link}
            mono={false}
          />
          <div className="flex flex-wrap gap-2">
            <Button asChild size="sm" variant="secondary">
              <a href={link} target="_blank" rel="noreferrer">
                View receipt
              </a>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              loading={busy}
              loadingLabel="Revoking"
              onClick={() => {
                void write("proof/revoke");
              }}
            >
              Revoke link
            </Button>
          </div>
          <p className="text-muted text-sm">
            Revoking disables this link. On-chain transactions remain public.
          </p>
        </>
      ) : (
        <>
          <Checkbox
            checked={consent}
            onCheckedChange={agree}
            disabled={busy}
            label="Allow anyone with the link to view this receipt"
            description="Shows amounts, timestamps, masked addresses and public transaction hashes. Pickup instructions stay private."
          />
          <Button
            disabled={!consent}
            variant="secondary"
            size="sm"
            loading={busy}
            loadingLabel="Creating link"
            onClick={() => {
              void write("proof");
            }}
          >
            Create receipt link
          </Button>
        </>
      )}
      {warning}
    </div>
  );
}
