import type { Metadata } from "next";
import { PublicOffer } from "@/components/settlement/public-offer";
import { getOffer } from "@/lib/settlement/offers-server";
import { money } from "@/lib/settlement/offer";
type Props = { params: Promise<{ code: string }> };
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const result = await getOffer("pay", (await params).code);
  const title =
    result.status === "ok"
      ? result.offer.item + " · " + money(result.offer.price) + " · Novera"
      : "Review an offer · Novera";
  const description =
    result.status === "ok" && result.offer.available
      ? "Pickup offer with a " +
        money(result.offer.reward) +
        " referral reward. ME Hub testnet · No real funds."
      : "Check current availability on Novera.";
  return {
    title,
    description,
    robots: { index: false, follow: false },
    referrer: "origin",
    openGraph: { title, description },
  };
}
export default async function Buy({ params }: Props) {
  return <PublicOffer kind="pay" token={(await params).code} />;
}
