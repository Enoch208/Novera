import MissingPosition from "@/components/settlement/missing-position";
import { PositionPage } from "@/components/settlement/position";
import { hash } from "@/lib/settlement/offer";
export const metadata = { title: "Order details · Novera" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const id = hash.safeParse((await params).id);
  if (!id.success) return <MissingPosition />;
  return <PositionPage position={{ id: id.data, operation: "pay" }} />;
}
