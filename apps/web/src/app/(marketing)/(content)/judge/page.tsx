import { ProductPage, PageLink } from "@/components/product/page";
import { Card } from "@/components/ui/card";
import { SaleReplay } from "@/components/landing/sale-replay";
import { Transactions } from "@/components/settlement/transactions";
import { record, replay } from "@/lib/settlement/record";
import { routes, routeTo } from "@/lib/routes";

export const metadata = { title: "Watch a sale · Novera" };

export default function Judge() {
  const date = new Date(record.startedUtc).toLocaleDateString("en-GB", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  return (
    <ProductPage
      title="Would you pay for this buyer twice?"
      description={"Campus Kitchen · Recorded " + date + " · ME Hub testnet · No real funds"}
      actions={<PageLink href={routes.offer}>Create an offer</PageLink>}
    >
      <SaleReplay replay={replay} />
      <section id="receipts" className="scroll-mt-24 space-y-4">
        <h2 className="font-display text-2xl font-medium">Check the receipts</h2>
        <div className="grid gap-4 md:grid-cols-2">
          {record.receipts.map((receipt, i) => {
            const refund = receipt.status === "refunded";
            return (
              <Card key={receipt.status} className="flex flex-col gap-4">
                <h3 className="text-lg font-medium">
                  {refund ? "Offer A · Refunded" : "Offer B · Kept"}
                </h3>
                <p className="text-body">
                  {refund ? "Ada" : "Tobi"}’s link · {replay.price} umec paid · {replay.reward} umec{" "}
                  {refund ? "returned to the budget" : "earned by Tobi"}
                </p>
                {receipt.credits.map((c) => (
                  <div key={c.kind} className="flex flex-wrap justify-between gap-2">
                    <span>
                      {c.kind === "buyerRefund"
                        ? "Buyer"
                        : c.kind === "referralReward"
                          ? "Tobi"
                          : "Shop"}{" "}
                      withdrew
                    </span>
                    <strong className="font-medium tabular-nums">
                      {c.kind === "referralReward" ? replay.reward : replay.price} umec
                    </strong>
                  </div>
                ))}
                <div className="mt-auto">
                  <PageLink href={routeTo.replayReceipt(i === 0 ? "a" : "b")}>
                    {refund ? "View refund" : "View payout"}
                  </PageLink>
                </div>
              </Card>
            );
          })}
        </div>
        <p className="text-muted text-sm">
          Internal testnet run · One reward per wallet at this shop. Ada and Tobi are names used for
          the replay.
        </p>
      </section>
      <Transactions record={record} />
    </ProductPage>
  );
}
