"use client";
import { useEffect, useState } from "react";
import type { BuyerOrder } from "@/lib/settlement/status";

// Elapsed time may retire a stale action. Only a new chain read can enable
// release or finalization, even if the user changes the device clock.
export function useOrderWindow(order?: BuyerOrder, countdown = false) {
  const deadline =
    order?.status === "paid"
      ? order.payment.pickupBy
      : order?.status === "holding"
        ? order.pickup?.unlockAt
        : undefined;
  const seconds =
    deadline && order?.timestamp ? Number(BigInt(deadline) - BigInt(order.timestamp)) : undefined;
  const ended = seconds !== undefined && seconds <= 0;
  const [tick, setTick] = useState<{ order: BuyerOrder; remaining: number }>();
  useEffect(() => {
    if (!order || !seconds || seconds <= 0) return;
    const start = performance.now();
    const wall = Date.now();
    const check = () => {
      const elapsed = Math.max(performance.now() - start, Date.now() - wall);
      const remaining = Math.max(0, seconds - Math.floor(elapsed / 1000));
      if (countdown || !remaining) setTick({ order, remaining });
      if (!remaining) stop();
    };
    const timer = window.setInterval(check, 1000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("pageshow", check);
    function stop() {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pageshow", check);
    }
    return stop;
  }, [order, seconds, countdown]);
  const remaining = tick && tick.order === order ? tick.remaining : seconds;
  const stale = !!deadline && !ended && !remaining;
  return { deadline, ended, remaining, stale };
}
