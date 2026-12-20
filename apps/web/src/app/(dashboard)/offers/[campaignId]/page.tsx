import { PublicOffer } from "@/components/settlement/public-offer";
import { offerMetadata } from "@/lib/settlement/offers-server";
type Props = { params: Promise<{ campaignId: string }> };
export async function generateMetadata({ params }: Props) {
  return offerMetadata("enroll", (await params).campaignId);
}
export default async function Invite({ params }: Props) {
  return <PublicOffer kind="enroll" token={(await params).campaignId} />;
}
