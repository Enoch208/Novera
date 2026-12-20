"use client";
import { useEffect } from "react";
import type { Deployment } from "@/lib/settlement/offer";
import type { BuyerOrder, Success } from "@/lib/settlement/status";
import type { Session } from "@/lib/settlement/wallet";
import { readOrderUpdate } from "@/lib/settlement/updates";

// Cover the first minute after collection or return deadlines. A background
// tab makes no requests. A visible tab also checks once on return from the shop.
export function useOrderUpdates(
  app: Deployment | null,
  session: Session | undefined | null,
  order: BuyerOrder | undefined,
  update: (result: Success) => void,
) {
  useEffect(() => {
    if (
      !app ||
      !session ||
      !order?.timestamp ||
      (order.status !== "paid" && order.status !== "holding")
    )
      return;
    const deadline = order.status === "paid" ? order.payment.pickupBy : order.pickup?.unlockAt;
    if (!deadline) return;
    const remaining = Number(BigInt(deadline) - BigInt(order.timestamp));
    let stopped = false;
    let running = false;
    let last = -Infinity;
    const visible = () => !stopped && !document.hidden;
    const check = async () => {
      if (!visible() || running || performance.now() - last < 1500) return;
      last = performance.now();
      running = true;
      try {
        const next = await readOrderUpdate(app, session, order);
        if (next && visible()) update(next);
      } catch {
        // Keep the verified snapshot. Manual refresh surfaces any session or network issue.
      } finally {
        running = false;
      }
    };
    const refresh = () => {
      void check();
    };
    const offsets = order.status === "holding" ? [1, 7, 18, 35, 60] : [1, 8];
    const timers = offsets.flatMap((after) => {
      const seconds = Math.max(0, remaining) + after;
      // Longer windows are checked when the user returns to the tab.
      if (seconds > 2147483 || (remaining <= 0 && (order.status === "paid" || after === 1)))
        return [];
      return [window.setTimeout(refresh, seconds * 1000)];
    });
    document.addEventListener("visibilitychange", refresh);
    return () => {
      stopped = true;
      timers.forEach((timer) => {
        window.clearTimeout(timer);
      });
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [app, session, order, update]);
}
