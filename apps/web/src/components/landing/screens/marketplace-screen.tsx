import Image from "next/image";
import { Search01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { AppFrame } from "./app-frame";
import { exampleCampaigns, exampleToken } from "./example-data";

const filters = [
  "One reward per wallet",
  "Campus Kitchen",
  "Main gate",
  "15 min pickup",
  "60 sec return window",
] as const;
export function MarketplaceScreen() {
  return (
    <AppFrame
      active="marketplace"
      title="Two offers, one lunch"
      actions={
        <span className="border-line bg-surface text-subtle flex h-8 w-56 items-center gap-2 rounded-full border px-3 text-[11px]">
          <HugeiconsIcon icon={Search01Icon} size={13} aria-hidden="true" />
          Campus pickup · Local demo
        </span>
      }
    >
      <div className="flex gap-2">
        {filters.map((filter, index) => (
          <span
            key={filter}
            className={`rounded-full px-3 py-1.5 text-[11px] font-medium ${index === 0 ? "bg-ink text-soft" : "bg-surface border-line text-muted border"}`}
          >
            {filter}
          </span>
        ))}
      </div>
      <div className="mt-5 grid grid-cols-3 gap-3">
        <div className="bg-surface border-hairline rounded-xl border p-4">
          <Image
            src="/demo/products/jollof.webp"
            width={700}
            height={561}
            alt="Jollof rice with grilled chicken and plantain"
            className="mx-auto h-48 w-auto"
          />
          <p className="mt-4 text-[15px] font-medium">Jollof &amp; grilled chicken</p>
          <p className="text-subtle mt-1 text-[12px]">20 test units · Campus Kitchen</p>
        </div>
        {exampleCampaigns.map((campaign) => (
          <div key={campaign.product} className="bg-surface border-hairline rounded-xl border p-4">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-[13px] font-medium">{campaign.product}</p>
                <p className="text-subtle mt-0.5 text-[11px]">{campaign.merchant}</p>
              </div>
              <span className="bg-lime-soft text-lime-deep rounded-full px-2 py-0.5 text-[10px] font-semibold">
                {campaign.reward} unit reward
              </span>
            </div>
            <div className="text-muted mt-4 grid grid-cols-3 gap-2 text-[10px]">
              <span>
                <span className="text-ink block font-mono text-[12px]">{campaign.price}</span>
                {exampleToken}
              </span>
              <span>
                <span className="text-ink block text-[12px] font-medium">
                  {campaign.slots} slots
                </span>
                per offer
              </span>
              <span>
                <span className="text-ink block text-[12px] font-medium">{campaign.hold}</span>
                hold
              </span>
            </div>
            <p className="text-body mt-5 text-[13px] leading-relaxed">
              {campaign.product.startsWith("Ada")
                ? "The buyer pays through Ada’s link. The shop holds 2 until the buyer returns or keeps the order."
                : "Tobi’s link can earn 2 only if the buyer has no open order or previous kept referral at this shop."}
            </p>
            <div className="mt-4">
              <div className="text-subtle flex justify-between text-[10px]">
                <span>Starting budget</span>
                <span className="font-mono">{campaign.budget} units</span>
              </div>
              <div className="bg-pill mt-1.5 h-1.5 rounded-full">
                <div className="bg-lime h-full rounded-full" style={{ width: "100%" }} />
              </div>
            </div>
          </div>
        ))}
      </div>
    </AppFrame>
  );
}
