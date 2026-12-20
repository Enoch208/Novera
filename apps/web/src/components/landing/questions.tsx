import {
  CheckListIcon,
  CheckmarkBadge01Icon,
  Coins01Icon,
  DatabaseIcon,
  HelpCircleIcon,
  Share08Icon,
  Shield01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { PillLink } from "@/components/ui/pill-link";
import { anchor, sections } from "@/lib/routes";

const questions = [
  {
    q: "Which link earns the reward?",
    a: "Ada and Tobi can both share a link. The first eligible payment reserves the reward. A refund releases it. Keeping the order earns it for that referrer.",
    audience: "Everyone",
    topic: "Sharing",
    icon: Share08Icon,
    tile: "bg-lime text-olive",
  },
  {
    q: "What does the shop pay?",
    a: "The shop funds rewards up front. A reward of 2 on a 20-unit sale leaves 18 before other costs. Network gas is separate. The pilot charges no platform fee.",
    audience: "Sellers",
    topic: "Fees",
    icon: Coins01Icon,
    tile: "bg-pink text-ink",
  },
  {
    q: "Can I get a refund?",
    a: "Cancel before pickup for a full refund. After you confirm pickup, the shop can refund during the return window. Withdraw your refund from the order.",
    audience: "Buyers",
    topic: "Refunds",
    icon: CheckmarkBadge01Icon,
    tile: "bg-lilac text-ink",
  },
  {
    q: "What counts as a first sale?",
    a: "The first kept referral order for a wallet at this shop, across all its offers. The pilot cannot identify other wallets you own or earlier cash purchases.",
    audience: "Everyone",
    topic: "Eligibility",
    icon: Shield01Icon,
    tile: "bg-olive text-lime",
  },
  {
    q: "What if the shop goes quiet?",
    a: "If pickup expires, anyone can release the buyer’s refund. After confirmed pickup and the return window, anyone can finalize a kept order. Each recipient withdraws separately.",
    audience: "Buyers",
    topic: "Deadlines",
    icon: CheckListIcon,
    tile: "bg-sky text-ink",
  },
  {
    q: "Who can see the payment?",
    a: "Wallet addresses, amounts and transactions are public on a blockchain. The Hub testnet replay masks the buyer’s address and uses test units with no cash value.",
    audience: "Everyone",
    topic: "Privacy",
    icon: DatabaseIcon,
    tile: "bg-lime-soft text-olive",
  },
] as const;

const columns = [questions.slice(0, 2), questions.slice(2, 4), questions.slice(4, 6)];

export function Questions() {
  return (
    <section
      id={sections.faq}
      className="mx-auto mt-24 max-w-[1000px] scroll-mt-24 px-5 lg:mt-[120px] xl:px-0"
    >
      <h2 className="font-display mx-auto max-w-[780px] text-center text-[36px] leading-[1.2] font-medium text-balance lg:text-h2">
        Straight answers to the hard questions
      </h2>
      <div className="mt-10 grid gap-3 md:grid-cols-3 lg:mt-[49px]">
        {columns.map((column, index) => (
          <div
            key={column[0]?.q}
            className={`flex flex-col gap-3 lg:gap-6 ${index === 1 ? "md:-translate-y-6" : ""}`}
          >
            {column.map((item) => (
              <article
                key={item.q}
                className="reveal bg-surface relative flex flex-col justify-between gap-8 rounded-3xl px-5 pt-12 pb-5 md:min-h-[300px]"
              >
                <HugeiconsIcon
                  icon={HelpCircleIcon}
                  size={36}
                  className="text-pill absolute top-4 right-5"
                  aria-hidden="true"
                />
                <div>
                  <h3 className="pr-10 font-medium">{item.q}</h3>
                  <p className="text-muted mt-2 text-sm">{item.a}</p>
                </div>
                <div className="flex items-center justify-between">
                  <p className="text-sm">
                    <span className="block font-medium">{item.audience}</span>
                    <span className="text-subtle">{item.topic}</span>
                  </p>
                  <span
                    aria-hidden="true"
                    className={`flex size-10 items-center justify-center rounded-lg ${item.tile}`}
                  >
                    <HugeiconsIcon icon={item.icon} size={20} />
                  </span>
                </div>
              </article>
            ))}
          </div>
        ))}
      </div>
      <div className="mt-10 flex justify-center">
        <PillLink href={anchor(sections.settlement)}>Read the settlement rules</PillLink>
      </div>
    </section>
  );
}
