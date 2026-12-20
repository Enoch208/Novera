import { afterEach, expect, it, vi } from "vitest";
import { getAddress, keccak256, stringToHex } from "viem";
import { readOrderUpdate } from "@/lib/settlement/updates";
import type { BuyerOrder } from "@/lib/settlement/status";
import type { Deployment } from "@/lib/settlement/offer";
import type { Session } from "@/lib/settlement/wallet";

const address = getAddress("0x" + "1".repeat(40));
const other = getAddress("0x" + "2".repeat(40));
const hash = (s: string) => keccak256(stringToHex(s));
const app: Deployment = {
  mode: "wallet",
  contract: getAddress("0x" + "3".repeat(40)),
  chainId: 400,
  origin: "http://localhost:3040",
};
const session: Session = { address, chainId: 400, csrfToken: "a".repeat(64) };
const order: BuyerOrder = {
  chainId: 400,
  contract: app.contract,
  orderId: hash("order"),
  buyer: address,
  seller: other,
  referrer: getAddress("0x" + "4".repeat(40)),
  reward: "2",
  price: "20",
  timestamp: "105",
  linkCommitment: hash("link"),
  status: "holding",
  readyAt: "101",
  pickup: { transaction: hash("pickup"), unlockAt: "110" },
  resolution: null,
  payment: { transaction: hash("pay"), pickupBy: "200" },
  credits: [],
  actions: [],
  confirmationState: "confirmed",
};
const mature = { ...order, timestamp: "110", actions: [{ method: "finalize" }] };
function setup(body: object, status = 200, changed = false) {
  let reads = 0;
  const send = vi.fn(({ method }: { method: string }) => {
    if (method === "eth_accounts")
      return Promise.resolve([changed && ++reads > 1 ? other : address]);
    if (method === "eth_chainId") return Promise.resolve("0x190");
    throw Error("Unexpected wallet request");
  });
  vi.stubGlobal("window", { ethereum: { request: send } });
  const fetch = vi.fn(() => Promise.resolve(Response.json(body, { status })));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
afterEach(() => {
  vi.unstubAllGlobals();
});

it("checks a deadline using only an authenticated read", async () => {
  const fetch = setup(mature);
  await expect(readOrderUpdate(app, session, order)).resolves.toEqual({
    type: "paid",
    order: mature,
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(
    "/api/settlement/orders/" + order.orderId,
    expect.objectContaining({ cache: "no-store", headers: { "X-CSRF-Token": session.csrfToken } }),
  );
});
it("ignores a timestamp change alone so the countdown stays anchored", async () => {
  setup({ ...order, timestamp: "109" });
  await expect(readOrderUpdate(app, session, order)).resolves.toBeNull();
});
it("discards the result after a wallet switch", async () => {
  setup(mature, 200, true);
  await expect(readOrderUpdate(app, session, order)).rejects.toThrow("ACCOUNT_CHANGED");
});
it.each([
  { confirmationState: "confirming" },
  { timestamp: "104" },
  { contract: address },
  { orderId: hash("another") },
  { linkCommitment: hash("other") },
  { seller: address },
  { price: "21" },
  { reward: "4" },
  { payment: { ...order.payment, transaction: hash("another") } },
  { pickup: { ...order.pickup, unlockAt: "111" } },
  { pickup: null },
])("rejects stale or unrelated order data (%#)", async (value) => {
  setup({ ...mature, ...value });
  await expect(readOrderUpdate(app, session, order)).rejects.toThrow();
});
