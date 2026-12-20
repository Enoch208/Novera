import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { Receipt } from "@/components/settlement/receipt";
import { ErrorState } from "@/components/ui/error-state";
import { Button } from "@/components/ui/button";
import { sharedProof } from "@/lib/settlement/reader";
import { record } from "@/lib/settlement/record";

export const metadata: Metadata = {
  title: "Shared receipt · Novera",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};
export const dynamic = "force-dynamic";

export default async function PublicReceipt({ params }: { params: Promise<{ publicId: string }> }) {
  const { publicId } = await params;
  const result = await sharedProof(
    publicId,
    process.env.NOVERA_SETTLEMENT_ADDRESS ?? record.contract,
  );
  if (result.status === "missing") notFound();
  if (result.status === "ok") return <Receipt receipt={result.receipt} />;
  return (
    <ErrorState
      title="We couldn’t verify this receipt"
      body={
        result.status === "invalid"
          ? "The receipt details don’t match this deployment. Ask the buyer for the original link."
          : "ME Hub or the receipt service is temporarily unavailable."
      }
      actions={
        <Button asChild variant="secondary">
          <a href={"/proof/" + encodeURIComponent(publicId)}>Try again</a>
        </Button>
      }
    />
  );
}
