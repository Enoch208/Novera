import { referralCode, referralPayee } from "@novera/protocol";
import { z } from "zod";
import type { Hex } from "viem";
import { amount, deployment, fundingReceipt, hash, walletAddress, type Deployment } from "./offer";
import { requireMatch } from "./payment";
import { assertWallet, browserWallet, CheckoutIssue, request, type Session } from "./wallet";

const role = z.enum(["seller", "buyer", "referrer"]);
export type Role = z.infer<typeof role>;
const count = z.int().nonnegative();
const metrics = z.object({
  paid: count,
  pickedUp: count,
  finalized: count,
  refunded: count,
  cancelled: count,
  expired: count,
  buyerWithdrawals: count,
  sellerWithdrawals: count,
  rewardWithdrawals: count,
  retainedSales: amount,
  rewardSpend: amount,
});
const campaign = z
  .object({
    campaignId: hash,
    item: z.string().nullable(),
    closed: z.boolean(),
    available: amount,
    reserved: amount,
    earned: amount,
    reclaimed: amount,
    deposit: amount,
    kept: count,
    refunded: count,
    fundedAtBlock: amount,
    endsAt: amount,
    activity: z.object({ optInOpens: count, optInStarts: count }).nullable(),
    metrics,
  })
  .refine(
    (c) =>
      c.metrics.finalized === c.kept &&
      c.metrics.refunded === c.refunded &&
      c.metrics.rewardSpend === c.earned &&
      (c.kept === 0
        ? c.earned === "0" && c.metrics.retainedSales === "0"
        : BigInt(c.earned) > 0n && BigInt(c.earned) % BigInt(c.kept) === 0n) &&
      c.kept + c.refunded <= c.metrics.pickedUp &&
      c.metrics.pickedUp + c.metrics.cancelled + c.metrics.expired <= c.metrics.paid &&
      BigInt(c.deposit) ===
        BigInt(c.available) + BigInt(c.reserved) + BigInt(c.earned) + BigInt(c.reclaimed),
  );
const order = z.object({
  orderId: hash,
  campaignId: hash,
  item: z.string().nullable(),
  block: amount,
  logIndex: z.int().nonnegative(),
  status: z.enum(["paid", "holding", "finalized", "expired", "refunded", "cancelled"]),
  price: amount,
  reward: amount,
  pickupBy: amount,
  unlockAt: amount.nullable(),
  readyAt: amount.nullable(),
  payoutStatus: z.enum(["withdrawn", "claimable"]).nullable(),
  rewardStatus: z.enum(["pending", "claimable", "withdrawn", "released"]),
});
export const overview = deployment.extend({
  role,
  wallet: walletAddress,
  stale: z.literal(false),
  block: amount,
  timestamp: amount,
  campaigns: z.array(campaign),
  orders: z.array(order),
});
export type Overview = z.infer<typeof overview>;
export function offerState(
  c: Pick<Overview["campaigns"][number], "closed" | "endsAt" | "available">,
  timestamp: string,
) {
  if (c.closed) return "Closed";
  if (BigInt(c.endsAt) <= BigInt(timestamp)) return "Expired";
  return BigInt(c.available) > 0n ? "Funded" : "Fully allocated";
}
export type Row = z.infer<typeof order>;
export const outstanding = (row: Row) => row.status === "paid" || row.status === "holding";
export function priority(row: Row, viewer: Role) {
  if (viewer === "referrer" && row.rewardStatus === "claimable") return 0;
  if (outstanding(row)) return 1;
  if (row.payoutStatus === "claimable") return 2;
  return 3;
}
export async function loadDashboard(app: Deployment, session: Session, viewer: Role) {
  const data = overview.parse(await request("me/dashboard/" + viewer, { csrf: session.csrfToken }));
  requireMatch(
    data.contract === app.contract &&
      data.mode === app.mode &&
      data.wallet === session.address &&
      data.role === viewer &&
      (viewer === "seller" || !data.campaigns.length),
  );
  await assertWallet(browserWallet(), session.address);
  // Keep active offers first, newest within each group.
  const priorityByState = { Funded: 0, "Fully allocated": 1, Expired: 2, Closed: 3 };
  data.campaigns
    .reverse()
    .sort(
      (a, b) =>
        priorityByState[offerState(a, data.timestamp)] -
        priorityByState[offerState(b, data.timestamp)],
    );
  data.orders.sort(
    (a, b) =>
      priority(a, viewer) - priority(b, viewer) ||
      (a.block === b.block ? b.logIndex - a.logIndex : BigInt(a.block) > BigInt(b.block) ? -1 : 1),
  );
  return data;
}
const links = deployment.extend({
  items: z.array(z.object({ code: referralCode, item: z.string(), campaignId: hash })),
  next: hash.nullable(),
});
export async function loadLinks(app: Deployment, session: Session, before?: Hex) {
  const page = links.parse(
    await request("me/links" + (before ? "?before=" + before : ""), { csrf: session.csrfToken }),
  );
  requireMatch(page.contract === app.contract && page.mode === app.mode);
  await assertWallet(browserWallet(), session.address);
  return page;
}

export type SavedLink = z.infer<typeof links>["items"][number];
const linkDetails = deployment.extend({
  campaignId: hash,
  item: z.string(),
  seller: walletAddress,
  price: amount,
  reward: amount,
  holdSeconds: z.int().positive(),
  endsAt: amount,
  remainingSlots: amount,
  block: amount,
  reason: z.enum(["CAMPAIGN_ENDED", "BUDGET_EXHAUSTED"]).nullable(),
  fundingReceipt,
  payeeCommitment: hash,
});
export async function loadLinkDetails(app: Deployment, session: Session, item: SavedLink) {
  const wallet = browserWallet();
  await assertWallet(wallet, session.address);
  const data = linkDetails.parse(
    await request("me/links/" + item.campaignId, { csrf: session.csrfToken }),
  );
  requireMatch(
    data.contract === app.contract &&
      data.mode === app.mode &&
      data.campaignId === item.campaignId &&
      data.item === item.item &&
      data.seller !== session.address &&
      (data.reason !== null || BigInt(data.remainingSlots) > 0n),
  );
  if (data.payeeCommitment !== referralPayee(item.code, session.address))
    throw new CheckoutIssue("ENROLLMENT_CHANGED");
  await assertWallet(wallet, session.address);
  return data;
}
