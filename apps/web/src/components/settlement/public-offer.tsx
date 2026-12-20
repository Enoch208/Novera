import { ErrorState } from "@/components/ui/error-state";
import { Button } from "@/components/ui/button";
import { getOffer } from "@/lib/settlement/offers-server";
import { OfferView } from "./offer-view";

export async function PublicOffer({ kind, token }: { kind: "pay" | "enroll"; token: string }) {
  const data = await getOffer(kind, token);
  if (data.status === "ok")
    return (
      <OfferView
        app={data.deployment}
        offer={data.offer}
        {...(kind === "pay" ? { code: token } : {})}
      />
    );
  if (data.status === "missing")
    return (
      <ErrorState
        title="Offer unavailable"
        body="This link is invalid or has been replaced. Ask for a new invitation."
      />
    );
  return (
    <ErrorState
      title={data.status === "waiting" ? "Waiting for funding" : "We couldn’t load the offer"}
      body="We need to confirm the offer on ME Hub before checkout."
      actions={
        <Button asChild variant="secondary">
          <a href={(kind === "pay" ? "/r/" : "/offers/") + encodeURIComponent(token)}>Try again</a>
        </Button>
      }
    />
  );
}
