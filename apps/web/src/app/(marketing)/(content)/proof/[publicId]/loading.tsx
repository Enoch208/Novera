import { LoadingSkeleton } from "@/components/product/page";

export default function Loading() {
  return (
    <div role="status" aria-label="Checking receipt">
      <LoadingSkeleton shape="detail" />
    </div>
  );
}
