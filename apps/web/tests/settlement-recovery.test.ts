import { afterEach, expect, it, vi } from "vitest";
import { getAddress, keccak256, stringToHex } from "viem";
import {
  checkAttempt,
  loadHistory,
  type HistoryContext,
  type HistoryItem,
} from "@/lib/settlement/recovery";
import { StaleLedger } from "@/lib/settlement/wallet";
import { explain } from "@/lib/settlement/errors";

const address = getAddress("0x" + "1".repeat(40));
const other = getAddress("0x" + "2".repeat(40));
const id = keccak256(stringToHex("order"));
const hash = keccak256(stringToHex("paid"));
const context: HistoryContext = {
  app: { chainId: 400, contract: other, mode: "wallet", origin: "http://localhost:3040" },
  session: { address, chainId: 400, csrfToken: "a".repeat(64) },
  operation: "pay",
};
const item: HistoryItem = {
  operation: "pay",
  id,
  value: "200",
  item: "Lunch",
  deadline: null,
  submission: null,
};
const scope = { ...context.app, wallet: address, operation: "pay" };
const checked = {
  ...scope,
  id,
  value: "200",
  block: "20",
  hash,
  requiredConfirmations: 2,
  confirmations: "2",
  status: "confirmed",
};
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
it("can verify an attempt without its wallet hash using only a scoped read", async () => {
  const read = setup(checked);
  await expect(checkAttempt(context, item)).resolves.toMatchObject({ status: "confirmed", hash });
  expect(read).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledWith(
    "/api/settlement/me/attempts/pay/" + id,
    expect.objectContaining({
      cache: "no-store",
      headers: { "X-CSRF-Token": context.session.csrfToken },
    }),
  );
});
it.each([
  { confirmations: "1" },
  { hash: null },
  { id: hash },
  { value: "300" },
  { wallet: other },
  { mode: "meId" },
  { contract: address },
  { operation: "fund" },
  { status: "confirming" },
])("rejects mismatched confirmation %j", async (change) => {
  setup({ ...checked, ...change });
  await expect(checkAttempt(context, item)).rejects.toThrow();
});
it("ignores history after a wallet switch during the request", async () => {
  setup({ ...scope, items: [item], next: null }, 200, true);
  await expect(loadHistory(context)).rejects.toThrow("ACCOUNT_CHANGED");
});
it("refuses a mixed history or cursor from a different operation", async () => {
  setup({ ...scope, items: [{ ...item, operation: "fund" }], next: null });
  await expect(loadHistory(context)).rejects.toThrow("SETTLEMENT_MISMATCH");
  setup({ ...scope, items: [item], next: hash });
  await expect(loadHistory(context)).rejects.toThrow("SETTLEMENT_MISMATCH");
});
it("shows the last verified block without substituting old balances", async () => {
  setup({ error: "CHAIN_UNAVAILABLE", stale: true, lastSyncedBlock: "95" }, 503);
  const error: unknown = await loadHistory(context).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(StaleLedger);
  expect(explain(error, false)).toContain("95");
});
