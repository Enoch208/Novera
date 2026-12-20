import Link from "next/link";
import { ProductPage, PageLink } from "@/components/product/page";
import { Card } from "@/components/ui/card";
import { routes } from "@/lib/routes";

export const metadata = { title: "Start on ME Hub · Novera" };
const choices = [
  [
    routes.offer,
    "Fund a reward",
    "Choose a price and budget, then send a shop invitation to a referrer.",
  ],
  [
    routes.rewards,
    "Recommend a shop",
    "Use the shop’s invitation to create a buyer link and track your rewards.",
  ],
  [
    routes.orders,
    "Find an order",
    "Buy through a referral link. Use the same wallet here to confirm pickup or withdraw a refund.",
  ],
] as const;

export default function Start() {
  return (
    <ProductPage
      title="Try your first sale"
      description="Choose your role. Each person needs a different test wallet."
      actions={<PageLink href={routes.replay}>Watch a sale</PageLink>}
    >
      <Card className="max-w-2xl">
        <ul className="divide-line divide-y">
          {choices.map(([href, title, detail]) => (
            <li key={href} className="py-4 first:pt-0 last:pb-0">
              <Link href={href} className="group block space-y-1 rounded-lg">
                <span className="font-display block text-xl font-medium underline-offset-4 group-hover:underline">
                  {title}
                </span>
                <span className="text-body block max-w-lg text-sm">{detail}</span>
              </Link>
            </li>
          ))}
        </ul>
      </Card>
      <details className="max-w-2xl space-y-3 text-sm">
        <summary className="cursor-pointer font-medium">Set up a test wallet</summary>
        <p>
          Open Novera in a browser with an EVM wallet on ME Hub testnet, chain 400. Use a separate
          test account with test MEC for network fees. Transactions and wallet addresses are public.
        </p>
        <p>
          Use the shop’s invitation to recommend. Only send buyers the link created by the referrer.
          Never enter a recovery phrase on Novera.
        </p>
        <div className="flex flex-wrap gap-x-6 gap-y-3">
          <a
            href="https://www.mec.me/en-US/faucet"
            className="underline underline-offset-4"
            target="_blank"
            rel="noreferrer"
          >
            Open testnet faucet
          </a>
          <a className="underline underline-offset-4" href={routes.identity}>
            Compare ME ID records
          </a>
        </div>
      </details>
    </ProductPage>
  );
}
