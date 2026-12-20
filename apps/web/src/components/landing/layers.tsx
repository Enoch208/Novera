import {
  CheckListIcon,
  Clock01Icon,
  Coins01Icon,
  GitBranchIcon,
  HierarchyIcon,
  QrCodeIcon,
  Search01Icon,
  SlidersHorizontalIcon,
  SourceCodeIcon,
  UserStar01Icon,
  Wallet01Icon,
  ApiIcon,
} from "@hugeicons/core-free-icons";
import { routes, sections } from "@/lib/routes";
import { FeatureBlock, type Feature } from "./feature-block";
import { StackedCards } from "./stacked-cards";
import { MarketplaceScreen } from "./screens/marketplace-screen";
import { NetworkScreen } from "./screens/network-screen";
import { ReputationScreen } from "./screens/reputation-screen";
import { StudioScreen } from "./screens/studio-screen";

const features: Feature[] = [
  {
    id: sections.marketplace,
    title: "One lunch, two offers",
    body: "Campus Kitchen sells jollof and grilled chicken for 20 test units. Each offer funds five rewards of 2. Only one kept order per wallet earns a reward across the shop.",
    chips: [
      { label: "Fixed price", icon: Coins01Icon },
      { label: "Pickup terms", icon: CheckListIcon },
      { label: "Five rewards", icon: Search01Icon },
    ],
    cta: { label: "Create an offer", href: routes.offer },
    tone: "lilac",
    screen: <MarketplaceScreen />,
  },
  {
    id: sections.network,
    title: "Who earns the reward?",
    body: "Ada and Tobi share the same lunch. A buyer pays through Ada’s link first. That payment holds the reward until a refund or a kept order decides the outcome.",
    chips: [
      { label: "Two links", icon: GitBranchIcon },
      { label: "One wallet", icon: QrCodeIcon },
      { label: "One reward", icon: HierarchyIcon },
    ],
    cta: { label: "Watch a sale", href: routes.replay },
    tone: "sky",
    screen: <NetworkScreen />,
  },
  {
    id: sections.settlement,
    title: "Pickup and returns",
    body: "Only the buyer confirms pickup. The shop can refund during the next 60 seconds in this demo. After that, anyone can finalize the order.",
    chips: [
      { label: "Buyer confirmation", icon: SlidersHorizontalIcon },
      { label: "Return window", icon: Clock01Icon },
      { label: "Full refund", icon: Wallet01Icon },
    ],
    cta: { label: "Review the terms", href: routes.howItWorks },
    tone: "lime",
    screen: <StudioScreen />,
  },
  {
    id: sections.reputation,
    title: "Follow the money",
    body: "The buyer gets 20 back on the first order. The second order is kept. The shop withdraws 20, Tobi withdraws 2 and the receipt shows each payment.",
    chips: [
      { label: "One referrer", icon: UserStar01Icon },
      { label: "Separate credits", icon: ApiIcon },
      { label: "Withdrawals", icon: SourceCodeIcon },
    ],
    cta: { label: "View receipts", href: routes.replay + "#receipts" },
    tone: "pink",
    screen: <ReputationScreen />,
  },
];

export function Layers() {
  return (
    <section data-reveal className="mx-auto mt-24 max-w-[1200px] px-5 lg:mt-[120px] xl:px-0">
      <h2 className="font-display max-w-[780px] text-[36px] leading-[1.2] font-medium text-balance lg:text-h2">
        From a recommendation to a receipt
      </h2>
      <div className="mt-10 flex flex-col gap-10">
        <StackedCards anchors={features.map((feature) => feature.id)}>
          {features.map((feature) => (
            <FeatureBlock key={feature.id} feature={feature} />
          ))}
        </StackedCards>
      </div>
    </section>
  );
}
