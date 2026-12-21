import Link from "next/link";
import { ProductPage, PageLink } from "@/components/product/page";
import { Card } from "@/components/ui/card";

const pages: Record<string, { title: string; paragraphs: string[] }> = {
  "how-it-works": {
    title: "How Novera works",
    paragraphs: [
      "A shop sets a pickup price and funds a fixed reward separately. Two people can recommend the same lunch. A wallet qualifies for one first kept referral across the shop’s offers.",
      "Paying through a link reserves the reward. The buyer can cancel before pickup. If pickup expires, anyone can release the refund. Only the buyer can confirm pickup.",
      "During the return window the shop can refund in full. A refund releases the reservation. After the window anyone can finalize a kept order. The seller and one referrer withdraw separately.",
    ],
  },
  trust: {
    title: "Inspect the evidence",
    paragraphs: [
      "Novera reads confirmed ME Hub testnet events and checks campaign budgets, buyer escrow and outstanding credits against the contract.",
      "The recorded sale and the public checkout use separate wallet-based deployments. The two-wallet comparison uses a local contract test with a controlled identity mapping.",
      "A transaction hash alone cannot prove success. Open the receipt to check its block, event and withdrawal status.",
    ],
  },
  pricing: {
    title: "Testnet pricing",
    paragraphs: [
      "The pickup pilot uses test MEC with no cash value. Five rewards of 2 umec require a deposit of 10 umec. Network gas is separate.",
      "Merchants choose the reward budget and terms for each campaign. A buyer sees the full token price before signing. Rewards are funded separately from the buyer’s payment.",
      "There is no enabled paid subscription checkout or published production fee schedule.",
    ],
  },
  support: {
    title: "Get help with a transaction",
    paragraphs: [
      "Keep your transaction hash, sale number, chain and request ID when reporting an issue. Never share a recovery phrase, passkey export or private key.",
      "Check service status for indexing delays. A confirmed onchain sale may appear in lists after the activity index catches up. Product access checks the chain directly.",
      "Merchant refund rights end when the purchase hold ends. Product delivery and merchant terms appear on the campaign and purchase pages.",
    ],
  },
  terms: {
    title: "Testnet terms",
    paragraphs: [
      "Novera is provided for testnet evaluation. Testnet tokens have no cash value, and simulated Demo actions have no onchain effect. Do not pay real money based on a displayed testnet offer.",
      "You control your account and signing credentials. Review the network, token, recipient and amount before signing. Onchain transactions may be irreversible.",
      "A merchant is responsible for the product, its description, delivery and applicable terms. Novera’s referral attribution and settlement evidence do not certify product quality or guarantee earnings.",
    ],
  },
  privacy: {
    title: "Privacy choices",
    paragraphs: [
      "Wallet addresses, transfers and settlement events are public on ME Hub. Shared receipts shorten addresses but public transaction hashes can identify participants.",
      "Only share a receipt if everyone involved understands this. Revoking a link stops new views through Novera. It cannot remove a public transaction or someone’s saved copy.",
      "The optional wallet comparison checks two signed messages and queries Hub records. Novera returns the relationship without saving the comparison. The network provider can observe lookups.",
      "Sharing checkout activity is optional. The merchant can see aggregate activity counts. Never give Novera a private key or recovery phrase.",
    ],
  },
  disclosures: {
    title: "Disclosures",
    paragraphs: [
      "Novera runs on ME Hub testnet, chain 400. Use test MEC only. Test orders have no cash value.",
      "The shop funds each reward separately. Referrers should disclose that a qualifying purchase can earn them a reward. The buyer pays the price shown plus network fees.",
      "A submitted payment still needs confirmation. The shop can issue a full refund during the return window. Once the sale is finalized the first-sale reward is spent for that wallet at that shop.",
    ],
  },
  "merchant-agreement": {
    title: "Merchant responsibilities",
    paragraphs: [
      "Provide an accurate product description, complete delivery instructions and terms before publishing a campaign. You are responsible for fulfilling purchases and responding to your buyers.",
      "Rewards use your separately funded campaign budget. Purchases reserve rewards during their hold; unused funds can be withdrawn only when a campaign is paused or ended. Reserved liabilities remain protected.",
      "Refunds are full refunds available before the hold ends. New policy versions require at least 24 hours’ notice and affect future purchases only. Never promise that an existing purchase’s terms can be changed.",
    ],
  },
  labs: {
    title: "Novera Labs",
    paragraphs: [
      "The enabled testnet journey covers campaign budgets, referral ancestry, purchase receipts and settlement. Additional integrations and experiments are not enabled product guarantees.",
    ],
  },
  maintenance: {
    title: "Service availability",
    paragraphs: [
      "Check current API, chain and activity index health before retrying a transaction. Keep the original transaction hash and order key when checking an uncertain outcome.",
    ],
  },
};

export function InformationPage({ section }: { section: string }) {
  const page = pages[section] ?? pages.disclosures;
  if (!page) return null;
  return (
    <ProductPage title={page.title}>
      <Card className="max-w-3xl space-y-5">
        {page.paragraphs.map((paragraph) => (
          <p className="text-body leading-relaxed" key={paragraph}>
            {paragraph}
          </p>
        ))}
        <div className="flex flex-wrap gap-2 pt-3">
          <PageLink href="/judge">Watch a sale</PageLink>
          <PageLink href="/judge#receipts">Inspect receipts</PageLink>
          <PageLink href="/start">Try a sale</PageLink>
        </div>
        <p className="text-subtle text-sm">
          <Link href="/legal/disclosures" className="underline">
            Disclosures
          </Link>{" "}
          ·{" "}
          <Link href="/legal/privacy" className="underline">
            Privacy
          </Link>
        </p>
      </Card>
    </ProductPage>
  );
}
