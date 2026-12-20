import { PublicOffer } from "@/components/settlement/public-offer";
export const metadata = {
  title: "Recommend an offer · Novera",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};
export default async function Invite({ params }: { params: Promise<{ campaignId: string }> }) {
  return <PublicOffer kind="enroll" token={(await params).campaignId} />;
}
