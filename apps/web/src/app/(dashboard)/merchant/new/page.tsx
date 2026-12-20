import { MerchantForm } from "@/components/settlement/merchant-form";
import { getDeployment } from "@/lib/settlement/offers-server";

export const metadata = { title: "Create an offer · Novera" };
export default async function Offer() {
  return <MerchantForm app={await getDeployment()} />;
}
