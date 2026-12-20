import { ProductPage, PageLink } from "@/components/product/page";
import { Card } from "@/components/ui/card";
import { ledger } from "@/components/landing/screens/example-data";
import { SaleReplay } from "@/components/landing/sale-replay";
import { routes } from "@/lib/routes";
export const metadata = { title: "Watch a sale · Novera" };

export default function Judge() {
  return (
    <ProductPage
      title="Would you pay for this buyer twice?"
      description="Campus Kitchen · Recorded local testnet sale · One reward per wallet · No real funds"
      actions={<PageLink href={routes.offer}>Create an offer</PageLink>}
    >
      <SaleReplay />
      <section id="receipts" className="scroll-mt-24 space-y-4">
        <h2 className="font-display text-2xl font-medium">Check the receipts</h2>
        <div className="grid gap-4 md:grid-cols-2">
          {ledger.orders.map((order, index) => (
            <Card key={order.id} className="space-y-4">
              <h3 className="text-lg font-medium">
                {index === 0 ? "Offer A · Refunded" : "Offer B · Kept"}
              </h3>
              <p className="text-body">
                {order.referrer}’s link · {order.price} paid · {order.reward}{" "}
                {order.status === "refunded" ? "returned to the budget" : "earned by Tobi"}
              </p>
              {order.credits.map((c) => (
                <div key={c.id} className="flex justify-between gap-3">
                  <span>{c.recipient} withdrew</span>
                  <strong>{c.amount} units</strong>
                </div>
              ))}
              <details>
                <summary className="cursor-pointer font-medium">Transactions and gas</summary>
                {[
                  { label: "Shop funded offer", stamp: ledger.offers[index]?.funded },
                  { label: "Buyer paid", stamp: order.payment },
                  { label: "Buyer confirmed pickup", stamp: order.pickup },
                  {
                    label: index === 0 ? "Shop refunded" : "Order finalized",
                    stamp: order.resolution,
                  },
                  ...order.credits.map((c) => ({
                    label: c.recipient + " withdrew",
                    stamp: c.withdrawn,
                  })),
                ].map(
                  ({ label, stamp }) =>
                    stamp && (
                      <div
                        key={stamp.hash}
                        className="border-line mt-3 space-y-1 border-t pt-3 text-sm"
                      >
                        <b>
                          {label} · Block {stamp.block}
                        </b>
                        <p>{new Date(stamp.at * 1000).toUTCString()}</p>
                        <p>Gas · {stamp.gas} wei</p>
                        <code className="block select-all break-all">{stamp.hash}</code>
                      </div>
                    ),
                )}
              </details>
            </Card>
          ))}
        </div>
        <p className="text-muted text-sm break-words">
          Anvil · Chain {ledger.chainId} · Native base units · {ledger.balance} held after
          withdrawals. Each recipient withdrew separately. This recorded run used a local contract.
          Meta Earth deployment is unverified.
        </p>
        <a className="font-medium underline" href="/judge/record" download>
          Download sale record
        </a>
      </section>
    </ProductPage>
  );
}
