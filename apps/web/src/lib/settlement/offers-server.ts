import "server-only";
import type { Metadata } from "next";
import { cache } from "react";
import { getAddress } from "viem";
import { referralCode } from "@novera/protocol";
import { config, hash, terms, money, offerPhoto, type Deployment, type OfferTerms } from "./offer";
import { read } from "./reader";
import { record } from "./record";

const pinned = () => getAddress(process.env.NOVERA_SETTLEMENT_ADDRESS ?? record.contract);
export const getDeployment = cache(async (): Promise<Deployment | null> => {
  try {
    const response = await read("/api/checkout/config", 5000);
    if (!response.ok) return null;
    const deployment = config.parse(await response.json());
    if (deployment.contract !== pinned()) return null;
    return deployment;
  } catch {
    return null;
  }
});

type Result =
  | { status: "ok"; offer: OfferTerms; deployment: Deployment }
  | { status: "missing" | "unavailable" | "waiting" };
export const getOffer = cache(async (kind: "pay" | "enroll", token: string): Promise<Result> => {
  if (!(kind === "pay" ? referralCode : hash).safeParse(token).success)
    return { status: "missing" };
  try {
    const [deployment, response] = await Promise.all([
      getDeployment(),
      read(kind === "pay" ? "/r/" + token : "/api/offers/" + token, 16000),
    ]);
    if (response.status === 404) return { status: "missing" };
    if (response.status === 409) return { status: "waiting" };
    if (!response.ok || !deployment) return { status: "unavailable" };
    const offer = terms.parse(await response.json());
    if (
      offer.contract !== deployment.contract ||
      offer.mode !== deployment.mode ||
      (kind === "pay" ? !offer.referrer || !offer.payeeCommitment : offer.campaignId !== token)
    )
      return { status: "unavailable" };
    return { status: "ok", offer, deployment };
  } catch {
    return { status: "unavailable" };
  }
});

// Link unfurlers use the same cached public read as the dashboard. Keep
// recipient identifiers and pickup instructions out of the preview.
export async function offerMetadata(kind: "pay" | "enroll", token: string): Promise<Metadata> {
  const data = await getOffer(kind, token);
  const buyer = kind === "pay";
  const offer = data.status === "ok" ? data.offer : null;
  const title = offer
    ? (buyer ? "" : "Recommend ") + offer.item + " · " + money(offer.price) + " · Novera"
    : (buyer ? "Review an offer" : "Recommend an offer") + " · Novera";
  const description =
    (offer?.available
      ? buyer
        ? "Pickup offer with a " + money(offer.reward) + " referral reward."
        : "Earn " +
          money(offer.reward) +
          " for a qualifying first purchase after the return window."
      : "Check current availability on Novera.") + " ME Hub testnet · No real funds.";
  const image = offerPhoto(offer?.item ?? "") ?? {
    src: "/icon.png",
    width: 192,
    height: 192,
    alt: "Novera",
  };
  const images =
    data.status === "ok"
      ? [
          {
            url: new URL(image.src, data.deployment.origin).href,
            width: image.width,
            height: image.height,
            alt: image.alt,
          },
        ]
      : [];
  return {
    title,
    description,
    robots: { index: false, follow: false },
    referrer: "no-referrer",
    openGraph: { title, description, siteName: "Novera", type: "website", images },
    twitter: { card: "summary", title, description, images },
  };
}
