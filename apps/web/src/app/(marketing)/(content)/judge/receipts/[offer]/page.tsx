import { notFound } from "next/navigation";
import { Receipt } from "@/components/settlement/receipt";
import { record } from "@/lib/settlement/record";

export function generateStaticParams() {
  return [{ offer: "a" }, { offer: "b" }];
}

export const metadata = { title: "Testnet receipt · Novera" };
export default async function RecordedReceipt({ params }: { params: Promise<{ offer: string }> }) {
  const { offer } = await params;
  if (offer !== "a" && offer !== "b") notFound();
  return <Receipt receipt={record.receipts[offer === "a" ? 0 : 1]} offer={offer} />;
}
