import { PublicOffer } from "@/components/settlement/public-offer";
import { offerMetadata } from "@/lib/settlement/offers-server";
type Props = { params: Promise<{ code: string }> };
export async function generateMetadata({ params }: Props) {
  return offerMetadata("pay", (await params).code);
}
export default async function Buy({ params }: Props) {
  return <PublicOffer kind="pay" token={(await params).code} />;
}
