import type { Deployment } from "./offer";
import { requireMatch } from "./payment";
import { readPosition, type BuyerOrder } from "./status";
import { assertWallet, browserWallet, type Session } from "./wallet";

// Background reads never request access, renew a session or ask for a signature.
export async function readOrderUpdate(app: Deployment, session: Session, current: BuyerOrder) {
  const wallet = browserWallet();
  await assertWallet(wallet, session.address);
  const latest = await readPosition(app, session, { operation: "pay", id: current.orderId });
  await assertWallet(wallet, session.address);
  requireMatch(latest.type === "paid");
  const next = latest.order;
  requireMatch(
    next.payment.transaction === current.payment.transaction &&
      next.payment.pickupBy === current.payment.pickupBy &&
      next.linkCommitment === current.linkCommitment &&
      next.buyer === current.buyer &&
      next.seller === current.seller &&
      next.referrer === current.referrer &&
      next.price === current.price &&
      next.reward === current.reward &&
      (!current.pickup ||
        (current.pickup.transaction === next.pickup?.transaction &&
          current.pickup.unlockAt === next.pickup.unlockAt)) &&
      next.timestamp &&
      BigInt(next.timestamp) >= BigInt(current.timestamp ?? 0),
  );
  const available = (order: BuyerOrder) =>
    order.actions
      .map((a) => a.method)
      .sort()
      .join(",");
  if (
    next.status === current.status &&
    next.readyAt === current.readyAt &&
    available(next) === available(current)
  )
    return null;
  return latest;
}
