import { type Address } from "viem";
import type { orderReceipt } from "./receipt.ts";
import { metaEarthTestnetId } from "./chains.ts";

export type Receipt = NonNullable<ReturnType<typeof orderReceipt>>;
const mask = (value: Address) => value.slice(0, 6) + "…" + value.slice(-4);

// Explicit allowlist. A public block reference can be followed to a public
// transaction, but private checkout data is never included in the response.
export function publicReceiptV1(
  receipt: Receipt,
  times: ReadonlyMap<bigint, bigint>,
  mode: "wallet" | "meId" = "wallet",
) {
  const { payment, pickup, resolution, credits } = receipt;
  if (!resolution || receipt.chainId !== metaEarthTestnetId) throw Error("Incomplete settlement");
  function event(name: string, ref: Pick<typeof payment, "block" | "transaction" | "logIndex">) {
    const timestamp = times.get(BigInt(ref.block));
    if (timestamp === undefined) throw Error("Missing block time");
    return {
      name,
      block: ref.block,
      transaction: ref.transaction,
      logIndex: ref.logIndex,
      timestamp: String(timestamp),
    };
  }
  const timeline = [
    event("OrderPaid", payment),
    ...(pickup ? [event("PickupConfirmed", pickup)] : []),
    event("OrderResolved", resolution),
    ...credits.flatMap((credit) => [
      event("CreditIssued", credit.issued),
      ...(credit.withdrawn ? [event("Withdrawal", credit.withdrawn)] : []),
    ]),
  ].sort((a, b) =>
    a.block === b.block ? a.logIndex - b.logIndex : BigInt(a.block) < BigInt(b.block) ? -1 : 1,
  );
  return {
    version: 1,
    chainId: receipt.chainId,
    contract: receipt.contract,
    mode,
    asset: "MEC",
    decimals: 18,
    seller: mask(receipt.seller),
    referrer: mask(receipt.referrer),
    status: receipt.status,
    price: receipt.price,
    reward: receipt.reward,
    pickupBy: payment.pickupBy,
    unlockAt: pickup?.unlockAt ?? null,
    credits: credits.map((credit) => ({
      kind: credit.kind,
      amount: credit.amount,
      issued: credit.issued.transaction,
      withdrawn: credit.withdrawn?.transaction ?? null,
    })),
    timeline,
    verification:
      "Check each transaction receipt on chain 400. Match the contract, event name, log index and amounts. A credit is paid out only when its Withdrawal event is present.",
  };
}
