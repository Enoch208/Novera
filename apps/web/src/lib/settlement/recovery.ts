import { z } from "zod";
import { type Hex } from "viem";
import { amount, deployment, hash, walletAddress, type Deployment } from "./offer";
import { requireMatch } from "./payment";
import { assertWallet, browserWallet, request, type Session } from "./wallet";

const operation = z.enum(["pay", "fund"]);
const scope = deployment.extend({ wallet: walletAddress, operation });
const entry = z.object({
  operation,
  id: hash,
  item: z.string().min(1).max(120),
  value: amount,
  deadline: amount.nullable(),
  submission: z.object({ hash }).nullable(),
});
const history = scope.extend({ items: z.array(entry).max(25), next: hash.nullable() });
const result = scope
  .extend({
    id: hash,
    value: amount,
    block: amount,
    hash: hash.nullable(),
    status: z.enum(["unseen", "pending", "confirming", "confirmed", "reverted"]),
    confirmations: amount.nullable(),
    requiredConfirmations: z.int().positive(),
  })
  .refine((v) => {
    if (v.status === "unseen") return v.confirmations === null;
    if (!v.hash) return false;
    if (v.status === "pending") return v.confirmations === null;
    if (!v.confirmations || BigInt(v.confirmations) === 0n) return false;
    const reached = BigInt(v.confirmations) >= BigInt(v.requiredConfirmations);
    return v.status === "confirming" ? !reached : reached;
  });
export type HistoryItem = z.infer<typeof entry>;
export type CheckedAttempt = z.infer<typeof result>;
export type HistoryContext = {
  app: Deployment;
  session: Session;
  operation: HistoryItem["operation"];
};

async function read({ app, session, operation }: HistoryContext, suffix: string) {
  const wallet = browserWallet();
  await assertWallet(wallet, session.address);
  const raw = await request("me/attempts/" + operation + suffix, { csrf: session.csrfToken });
  const checked = scope.parse(raw);
  requireMatch(
    checked.contract === app.contract &&
      checked.mode === app.mode &&
      checked.wallet === session.address &&
      checked.operation === operation,
  );
  await assertWallet(wallet, session.address);
  return raw;
}

export async function loadHistory(context: HistoryContext, before?: Hex) {
  const page = history.parse(await read(context, before ? "?before=" + before : ""));
  requireMatch(
    page.items.every((i) => i.operation === context.operation && i.id !== before) &&
      (!page.next || page.next === page.items.at(-1)?.id),
  );
  return page;
}
export async function checkAttempt(context: HistoryContext, item: HistoryItem) {
  requireMatch(context.operation === item.operation);
  const checked = result.parse(await read(context, "/" + item.id));
  requireMatch(checked.id === item.id && checked.value === item.value);
  return checked;
}
