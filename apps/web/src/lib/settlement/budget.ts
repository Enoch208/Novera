import { z } from "zod";
import type { Hex } from "viem";
import { amount, deployment, hash, type Deployment } from "./offer";
import { requireMatch } from "./payment";
import { request } from "./wallet";

const ledger = deployment.extend({
  stale: z.literal(false),
  block: amount,
  campaigns: z.array(
    z.object({
      campaignId: hash,
      deposit: amount,
      available: amount,
      reserved: amount,
      earned: amount,
      reclaimed: amount,
      closed: z.boolean(),
    }),
  ),
  orders: z.array(z.object({ campaignId: hash, orderId: hash, role: z.string() })),
  credits: z.array(
    z.object({
      kind: z.string(),
      sourceId: hash,
      allocationId: hash,
      amount,
      withdrawn: hash.nullable(),
      withdrawal: z.object({ transaction: hash }).nullable(),
    }),
  ),
});

export async function readBudget(app: Deployment, id: Hex, deposit: string, csrf: string) {
  const snapshot = ledger.parse(await request("me/settlement", { csrf }));
  requireMatch(snapshot.contract === app.contract && snapshot.mode === app.mode);
  const campaign = snapshot.campaigns.find((c) => c.campaignId === id);
  requireMatch(
    campaign &&
      campaign.deposit === deposit &&
      [campaign.available, campaign.reserved, campaign.earned, campaign.reclaimed].reduce(
        (sum, n) => sum + BigInt(n),
        0n,
      ) === BigInt(deposit),
  );
  const orders = new Set(
    snapshot.orders.filter((o) => o.campaignId === id && o.role === "seller").map((o) => o.orderId),
  );
  const credits = snapshot.credits.filter(
    (c) =>
      (c.kind === "budgetReclaim" && c.sourceId === id) ||
      (c.kind === "saleProceeds" && orders.has(c.sourceId)),
  );
  requireMatch(credits.every((c) => c.withdrawn === (c.withdrawal?.transaction ?? null)));
  return { ...campaign, orders: orders.size, credits, block: snapshot.block };
}
export type Budget = Awaited<ReturnType<typeof readBudget>>;
