import { notFound } from "next/navigation";
import { PositionPage } from "@/components/settlement/position";
import { hash } from "@/lib/settlement/offer";
export const metadata = { title: "Manage offer · Novera" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const id = hash.safeParse((await params).id);
  if (!id.success) notFound();
  return <PositionPage position={{ id: id.data, operation: "fund" }} />;
}
