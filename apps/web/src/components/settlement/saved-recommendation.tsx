"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { routeTo } from "@/lib/routes";
import { explain } from "@/lib/settlement/errors";
import { loadLinkDetails, type SavedLink } from "@/lib/settlement/dashboard";
import { duration, hash, money, short, when, type Deployment } from "@/lib/settlement/offer";
import type { Session } from "@/lib/settlement/wallet";
import { ShareLink } from "./outcome";

type Props = { app: Deployment; session: Session; item: SavedLink };
type Info = Awaited<ReturnType<typeof loadLinkDetails>>;

function Details({ app, session, item }: Props) {
  const [result, set] = useState<Info | string>();
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let current = true;
    const refresh = () => {
      set(undefined);
      retry((n) => n + 1);
    };
    const visibility = () => {
      if (!document.hidden) refresh();
    };
    document.addEventListener("visibilitychange", visibility);
    let timer: ReturnType<typeof setTimeout> | undefined;
    void loadLinkDetails(app, session, item).then(
      (data) => {
        if (!current) return;
        set(data);
        if (!data.reason)
          timer = setTimeout(() => {
            if (current) set("Check availability again before sharing this link.");
          }, 60000);
      },
      (error: unknown) => {
        if (current) set(explain(error, app.mode === "meId"));
      },
    );
    return () => {
      current = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [app, session, item, attempt]);
  if (!result)
    return (
      <p className="text-muted text-sm" role="status">
        Checking this offer…
      </p>
    );
  if (typeof result === "string" || result.reason) {
    const ended = typeof result !== "string" && result.reason === "CAMPAIGN_ENDED";
    return (
      <div className="space-y-3">
        <p role="status" className="text-body text-sm">
          {typeof result === "string"
            ? result
            : ended
              ? "This offer has ended. You can still track earlier orders below."
              : "All rewards are allocated. Check again if an order is cancelled."}
        </p>
        {!ended && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              set(undefined);
              retry((n) => n + 1);
            }}
          >
            Check again
          </Button>
        )}
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <div className="bg-soft space-y-1 rounded-xl p-3 text-sm">
        <p className="font-medium">
          {money(result.reward)} reward · {result.remainingSlots}{" "}
          {result.remainingSlots === "1" ? "slot" : "slots"} left
        </p>
        <p className="text-body">
          Shop {short(result.seller)} · {money(result.price)} per order
        </p>
        <p className="text-muted">
          Returns close {duration(result.holdSeconds)} after pickup. Earn when the sale is
          finalized. Offer ends {when(result.endsAt)}.
        </p>
      </div>
      <ShareLink url={app.origin + "/r/" + item.code} compact />
    </div>
  );
}

export function SavedRecommendation(props: Props) {
  const [open, toggle] = useState(false);
  return (
    <details
      className="group py-3"
      name="recommendation"
      onToggle={(event) => {
        toggle(event.currentTarget.open);
      }}
    >
      <summary className="cursor-pointer font-medium [overflow-wrap:anywhere]">
        <span
          className="inline-block max-w-[calc(100%-1.5rem)] truncate align-bottom group-open:whitespace-normal"
          title={props.item.item}
        >
          {props.item.item}
        </span>
      </summary>
      {open && (
        <div className="mt-3 max-w-xl">
          <Details {...props} />
        </div>
      )}
    </details>
  );
}

export function Invitation({ app }: { app: Deployment }) {
  const router = useRouter();
  const [invalid, report] = useState(false);
  return (
    <details name="recommendation" className="pt-3 text-sm">
      <summary className="cursor-pointer font-medium">Open a shop invitation</summary>
      <form
        className="mt-3 max-w-xl space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          const value = new FormData(e.currentTarget).get("invitation");
          const raw = typeof value === "string" ? value.trim() : "";
          const id = hash.safeParse(raw.split("/").at(-1));
          if (!id.success || raw !== app.origin + routeTo.invitation(id.data)) {
            report(true);
            return;
          }
          report(false);
          router.push(routeTo.invitation(id.data));
        }}
      >
        <Field
          label="Invitation link"
          error={
            invalid
              ? "Paste the full shop invitation from this Novera site. Buyer links won’t work here."
              : undefined
          }
        >
          <Input
            name="invitation"
            inputMode="url"
            autoComplete="off"
            required
            maxLength={512}
            onChange={() => {
              report(false);
            }}
          />
        </Field>
        <Button size="sm" variant="secondary" type="submit">
          Review offer
        </Button>
      </form>
    </details>
  );
}
