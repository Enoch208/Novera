import { ProductPage } from "@/components/product/page";
import { Card } from "@/components/ui/card";
import { Skeleton, SkeletonText } from "@/components/ui/skeleton";

export default function LoadingOffer() {
  return (
    <ProductPage title="Checking the offer">
      <Card className="max-w-3xl space-y-5">
        <p className="text-body" role="status">
          Checking funding and remaining rewards on ME Hub. No wallet action needed.
        </p>
        <div className="space-y-5" aria-hidden="true">
          <SkeletonText lines={2} />
          <Skeleton className="h-24 rounded-xl" />
          <SkeletonText lines={3} />
          <Skeleton className="h-11 w-full rounded-full" />
        </div>
      </Card>
    </ProductPage>
  );
}
