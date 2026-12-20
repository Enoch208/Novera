import recording from "./recording.json";
export const exampleToken = "test units";
export const { ledger, frames } = recording;
export const exampleCampaigns = ledger.offers.map((offer, index) => ({
  product: (index === 0 ? "Ada" : "Tobi") + "’s recommendation",
  merchant: "Campus Kitchen · Offer " + (index === 0 ? "A" : "B"),
  reward: offer.reward,
  price: offer.price,
  slots: offer.slots,
  hold: String(offer.holdSeconds) + " sec",
  budget: String(Number(offer.reward) * Number(offer.slots)),
}));
export const exampleSplit = [
  { name: "Tobi", role: "Kept order", weight: "100%", amount: "2" },
  { name: "Ada", role: "Refunded order", weight: "0%", amount: "0" },
];
