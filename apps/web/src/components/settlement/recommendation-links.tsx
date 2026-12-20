"use client";
import { useState } from "react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { loadLinks } from "@/lib/settlement/dashboard";
import type { Deployment } from "@/lib/settlement/offer";
import type { Session } from "@/lib/settlement/wallet";
import { Resource } from "./resource";
import { SavedRecommendation, Invitation } from "./saved-recommendation";

type Props = { app: Deployment; session: Session };
type Page = Awaited<ReturnType<typeof loadLinks>>;
function Links({ app, session, initial }: Props & { initial: Page }) {
  const [page, set] = useState(initial);
  const [visible, show] = useState(3);
  const [busy, loading] = useState(false);
  const [error, report] = useState(false);
  async function more() {
    if (busy) return;
    if (visible < page.items.length) {
      show(visible + 3);
      return;
    }
    if (!page.next) return;
    loading(true);
    report(false);
    try {
      const next = await loadLinks(app, session, page.next);
      set({ ...next, items: [...page.items, ...next.items] });
      show(page.items.length + 3);
    } catch {
      report(true);
    } finally {
      loading(false);
    }
  }
  return (
    <div className="divide-line divide-y">
      {page.items.length === 0 && (
        <p className="text-body text-sm pb-3">
          Use a shop invitation to create your first buyer link.
        </p>
      )}
      {page.items.slice(0, visible).map((item) => (
        <SavedRecommendation key={item.campaignId} item={item} app={app} session={session} />
      ))}
      {error && <p role="alert">Couldn’t load more links. Try again.</p>}
      {(page.next || visible < page.items.length) && (
        <Button
          size="sm"
          loading={busy}
          variant="secondary"
          onClick={() => {
            void more();
          }}
        >
          More links
        </Button>
      )}
      <Invitation app={app} />
    </div>
  );
}
export function RecommendationLinks({ app, session }: Props) {
  return (
    <Card className="space-y-2">
      <h2 className="font-display text-2xl font-medium">Your links</h2>
      <Resource title="Your links" load={() => loadLinks(app, session)}>
        {(initial) => <Links app={app} session={session} initial={initial} />}
      </Resource>
    </Card>
  );
}
