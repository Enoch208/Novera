import { ProductPage, PageLink } from "@/components/product/page";
import { Card } from "@/components/ui/card";

export default function Missing() {
  return (
    <ProductPage title="Check this link">
      <Card className="max-w-xl space-y-4">
        <p className="text-body">
          The link is incomplete. Find an order or offer with the wallet you used to pay or fund it.
        </p>
        <div className="flex flex-wrap gap-2">
          <PageLink href="/orders">Find an order</PageLink>
          <PageLink href="/merchant">Find an offer</PageLink>
        </div>
      </Card>
    </ProductPage>
  );
}
