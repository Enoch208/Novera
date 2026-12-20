import { afterEach, expect, it, vi } from "vitest";
import {
  checkoutAbi,
  evmUnitsPerUmec,
  referralPayee,
  walletBuyerTag,
  walletMerchantScope,
} from "@novera/protocol";
import { encodeFunctionData, getAddress, keccak256, stringToHex, type Address } from "viem";
import { createSiweMessage } from "viem/siwe";
import { short, type Deployment } from "@/lib/settlement/offer";
import { inspectPayment, type Payment } from "@/lib/settlement/payment";
import { reconcile, saveAttempt, storageKey, type Attempt } from "@/lib/settlement/status";
import { assertWallet, checkChallenge } from "@/lib/settlement/wallet";

const address = (digit: string) => getAddress("0x1234" + digit.repeat(32) + "6789");
const digest = (value: string) => keccak256(stringToHex(value));
const app: Deployment = {
  chainId: 400,
  mode: "wallet",
  origin: "https://shop.example",
  contract: address("1"),
};
const buyer = address("2"),
  referrer = address("3"),
  seller = address("4");
const session = { address: buyer, chainId: 400, csrfToken: "0".repeat(64) } as const;
const code = "t".repeat(32);
const id = digest("order");
const merchantScope = walletMerchantScope(seller);
const permit = {
  orderId: id,
  campaignId: digest("campaign"),
  termsHash: digest("terms"),
  merchantScope,
  buyer,
  buyerTag: walletBuyerTag(merchantScope, buyer),
  referrer,
  linkCommitment: digest(code),
  price: 20n * evmUnitsPerUmec,
  reward: 2n * evmUnitsPerUmec,
  nonce: digest("nonce"),
  deadline: 1100n,
};
const intent: Payment = {
  kind: "pay",
  code,
  offer: {
    ...app,
    campaignId: permit.campaignId,
    termsHash: permit.termsHash,
    item: "Lunch",
    pickupNote: null,
    remainingSlots: "5",
    seller,
    referrer: short(referrer),
    payeeCommitment: referralPayee(code, referrer),
    price: String(permit.price),
    reward: String(permit.reward),
    endsAt: "2000",
    pickupSeconds: 900,
    holdSeconds: 60,
    available: true,
    reason: null,
    fundingReceipt: { transaction: digest("fund"), confirmations: "2", requiredConfirmations: 2 },
  },
};
function preview(payee: Address = referrer) {
  const data = encodeFunctionData({
    abi: checkoutAbi,
    functionName: "pay",
    args: [{ ...permit, referrer: payee }, "0x1234"],
  });
  return {
    status: "simulated",
    timestamp: "1000",
    deadline: "1100",
    gasEstimate: "100000",
    gasLimit: "120000",
    gasPrice: "1",
    transaction: { from: buyer, to: app.contract, chainId: 400, data, value: String(permit.price) },
    feeReserveEvm: String(evmUnitsPerUmec),
    requiredBalanceEvm: String(permit.price + evmUnitsPerUmec),
  };
}
const check = (input: unknown) => inspectPayment(intent, app, buyer, id, input);
const attempt: Attempt = {
  id,
  wallet: buyer,
  contract: app.contract,
  operation: "pay",
  deadline: "1100",
  value: String(permit.price),
};
afterEach(() => {
  vi.unstubAllGlobals();
});
it("binds a reviewed checkout to the full address even when two masks match", () => {
  expect(check(preview()).id).toEqual(id);
  expect(short(address("5"))).toEqual(short(referrer));
  expect(() => check(preview(address("5")))).toThrow("SETTLEMENT_MISMATCH");
  expect(() =>
    inspectPayment({ ...intent, code: "b".repeat(32) }, app, buyer, id, preview()),
  ).toThrow("SETTLEMENT_MISMATCH");
});
it.each([{ from: seller }, { to: referrer }, { chainId: 1 }, { value: "0" }])(
  "rejects changed transaction fields %o before wallet approval",
  (change) => {
    const p = preview();
    expect(() => check({ ...p, transaction: { ...p.transaction, ...change } })).toThrow();
  },
);
it.each([
  { deadline: "1000" },
  { gasPrice: "0" },
  { gasLimit: "99999" },
  { requiredBalanceEvm: "0" },
  { feeReserveEvm: "0", requiredBalanceEvm: String(permit.price) },
])("rejects a stale deadline or inconsistent network estimate %o", (change) => {
  expect(() => check({ ...preview(), ...change })).toThrow("SETTLEMENT_MISMATCH");
});
it("checks the exact site, statement and lifetime before asking for a signature", () => {
  const issuedAt = new Date(),
    expirationTime = new Date(issuedAt.getTime() + 300000);
  const nonce = "a".repeat(48);
  const message = createSiweMessage({
    address: buyer,
    nonce,
    chainId: 400,
    version: "1",
    domain: "shop.example",
    uri: app.origin,
    issuedAt,
    expirationTime,
    statement: "Sign in to Novera. This request does not authorize a transaction.",
  });
  const data = { message, nonce, expiresAt: expirationTime.toISOString() };
  expect(checkChallenge(data, app, buyer)).toEqual({ message, nonce });
  for (const altered of [
    message.replace("shop.example", "other.example"),
    message.replace("Sign in", "Pay"),
    message.replace("Chain ID: 400", "Chain ID: 1"),
  ])
    expect(() => checkChallenge({ ...data, message: altered }, app, buyer)).toThrow(
      "INVALID_CHALLENGE",
    );
});
it("invalidates an approval when the wallet switches account or chain", async () => {
  const wallet = (chain: string, account: Address) => ({
    request: ({ method }: { method: string }) =>
      Promise.resolve(method === "eth_chainId" ? chain : [account]),
  });
  await expect(assertWallet(wallet("0x190", seller), buyer)).rejects.toThrow("ACCOUNT_CHANGED");
  await expect(assertWallet(wallet("0x1", buyer), buyer)).rejects.toThrow("WRONG_CHAIN");
});
it("keeps local recovery scoped to the deployment and link and fails closed when blocked", () => {
  const key = storageKey(app, code);
  expect(key).not.toContain(code);
  expect(key).not.toBe(storageKey(app, "b".repeat(32)));
  expect(key).not.toBe(storageKey({ ...app, contract: seller }, code));
  vi.stubGlobal("sessionStorage", {
    setItem: () => {
      throw Error("blocked");
    },
  });
  expect(() => {
    saveAttempt(key, attempt);
  }).toThrow("STORAGE_UNAVAILABLE");
});
it("recovers a missing hash only after an authenticated matching receipt reaches finality", async () => {
  const receipt = {
    orderId: id,
    buyer,
    chainId: 400,
    contract: app.contract,
    price: String(permit.price),
    status: "paid",
    payment: { transaction: digest("paid"), pickupBy: "1800" },
    readyAt: null,
    pickup: null,
    resolution: null,
    credits: [],
    actions: [],
    linkCommitment: digest(code),
    confirmationState: "confirmed",
  };
  const read = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ status: "awaitingPayment" }))
    .mockResolvedValueOnce(Response.json({ ...receipt, confirmationState: "confirming" }))
    .mockResolvedValueOnce(Response.json({ ...receipt, linkCommitment: digest("another link") }))
    .mockResolvedValueOnce(Response.json(receipt));
  vi.stubGlobal("fetch", read);
  await expect(reconcile(app, attempt, session, code)).resolves.toBeNull();
  await expect(reconcile(app, attempt, session, code)).resolves.toBeNull();
  await expect(reconcile(app, attempt, session, code)).rejects.toThrow("SETTLEMENT_MISMATCH");
  await expect(reconcile(app, attempt, session, code)).resolves.toMatchObject({
    type: "paid",
    order: receipt,
  });
  for (const [url, options] of read.mock.calls) {
    expect(url).toBe("/api/settlement/orders/" + id);
    expect(options).not.toHaveProperty("body");
  }
});
