import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  eligibilityMode,
  evmUnitsPerUmec,
  metaEarthTestnetId,
  readPublicReceiptV1,
  type TransactionInput,
} from "@novera/protocol";
import {
  createTestClient,
  defineChain,
  http,
  keccak256,
  publicActions,
  walletActions,
  type Hex,
  type Abi,
} from "viem";
import { foundry } from "viem/chains";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { withAnvil } from "../../../scripts/anvil.ts";
import { createApi } from "../src/app.ts";
import { settlementReader } from "../src/checkout/chain.ts";
import { createCheckout } from "../src/checkout/service.ts";
import type { Eligibility } from "../src/identity/hub.ts";
import { identityPolicy, type IdentityPolicy } from "../src/identity/policy.ts";
import { mobileSession, withBrowserApi } from "./browser/session.ts";

type Checkout = ReturnType<typeof createCheckout>;
type Funding = Awaited<ReturnType<Checkout["prepare"]>>;
type Quote = Awaited<ReturnType<Checkout["quote"]>>;
type Preflight = Awaited<ReturnType<Checkout["preflight"]>>;
type Order = Awaited<ReturnType<Checkout["order"]>>;
type Attempts = ReturnType<Checkout["attempts"]>;
type Operation = TransactionInput["operation"];
type WalletCall = { method: "eth_sendTransaction"; params: [Preflight["transaction"]] };
type Reply = { hash: Hex } | { code: 4001 };
type BrowserProvider = { requestFixture: (call: WalletCall) => Promise<Reply> };
const chain = defineChain({ ...foundry, id: metaEarthTestnetId, name: "Local browser checkout" });
const account = () => privateKeyToAccount(generatePrivateKey());
const artifact = new URL(
  "../../../packages/contracts/out/NoveraSettlement.sol/NoveraSettlement.json",
  import.meta.url,
);
const { abi, bytecode } = JSON.parse(await readFile(artifact, "utf8")) as {
  abi: Abi;
  bytecode: { object: Hex };
};

await withAnvil(chain.id, async (port) => {
  const transport = http("http://127.0.0.1:" + String(port), { retryCount: 0 });
  const rpc = createTestClient({
    transport,
    chain,
    mode: "anvil",
    cacheTime: 0,
    pollingInterval: 50,
  })
    .extend(publicActions)
    .extend(walletActions);
  const signer = account(),
    seller = account(),
    referrer = account(),
    buyer = account();
  const identities = new Map([
    [seller.address, "test-seller"],
    [buyer.address, "test-buyer"],
    [referrer.address, "test-referrer"],
  ]);
  for (const address of identities.keys()) await rpc.setBalance({ address, value: 10n ** 20n });
  const deploy = await rpc.deployContract({
    account: seller,
    abi,
    bytecode: bytecode.object,
    args: [signer.address, eligibilityMode.meId],
  });
  const { contractAddress: address } = await rpc.waitForTransactionReceipt({
    hash: deploy,
    timeout: 10_000,
  });
  assert(address);
  const code = await rpc.getCode({ address });
  assert(code);
  const pin = {
    checkpoint: (await rpc.getBlock({ blockNumber: 1n })).hash,
    codeHash: keccak256(code),
  };
  let failure: { wallet: string; status: Exclude<Eligibility, "linked"> } | undefined;
  const identity: IdentityPolicy = identityPolicy(address, generatePrivateKey(), (wallet) => {
    if (failure?.wallet === wallet) return Promise.resolve({ status: failure.status });
    const did = identities.get(wallet);
    return Promise.resolve(did ? { status: "linked", did } : { status: "missing" });
  });
  let checkout: Checkout | undefined;
  try {
    await withBrowserApi(
      (origin) => {
        checkout = createCheckout({
          address,
          signer,
          identity,
          transport,
          path: ":memory:",
          webOrigin: origin,
          quantum: evmUnitsPerUmec,
          confirmations: 2,
          read: settlementReader(transport, address, signer.address, eligibilityMode.meId, pin),
        });
        return createApi(origin, checkout, () => Promise.resolve("linked"));
      },
      async (origin, browser) => {
        async function participant(wallet: PrivateKeyAccount) {
          const session = await mobileSession(browser, origin, wallet);
          let approved: Preflight["transaction"] | undefined;
          // This test wallet signs only a single approved call to the fresh
          // loopback deployment. No key or account secret enters the page.
          await session.page.exposeFunction(
            "requestFixture",
            async (call: WalletCall): Promise<Reply> => {
              const tx = approved;
              approved = undefined;
              if (!tx) return { code: 4001 };
              assert.equal(call.method, "eth_sendTransaction");
              assert.deepEqual(call.params, [tx]);
              assert.equal(tx.from, wallet.address);
              assert.equal(tx.to, address);
              assert.equal(tx.chainId, chain.id);
              const hash = await rpc.sendTransaction({
                account: wallet,
                to: tx.to,
                data: tx.data,
                value: BigInt(tx.value),
                gas: 650000n,
              });
              return { hash };
            },
          );
          const preflight = (operation: Operation, id: Hex) =>
            session.request<Preflight>("/api/transactions/preflight/" + operation + "/" + id, {
              consent: "checkout",
            });
          const submit = async (tx: Preflight["transaction"], accept: boolean) => {
            approved = accept ? tx : undefined;
            try {
              return await session.page.evaluate(async (transaction) => {
                const provider = globalThis as unknown as BrowserProvider;
                return provider.requestFixture({
                  method: "eth_sendTransaction",
                  params: [transaction],
                });
              }, tx);
            } finally {
              approved = undefined;
            }
          };
          const perform = async (operation: Operation, id: Hex) => {
            const { transaction } = await preflight(operation, id);
            const reply = await submit(transaction, true);
            assert("hash" in reply);
            const receipt = await rpc.waitForTransactionReceipt({
              hash: reply.hash,
              timeout: 10000,
            });
            assert.equal(receipt.status, "success");
            const { trackingId } = await session.request<{ trackingId: Hex }>("/api/transactions", {
              key: "track-" + reply.hash,
              body: { operation, id, hash: reply.hash },
            });
            const route = "/api/transactions/" + trackingId;
            assert.equal((await session.request<{ status: string }>(route)).status, "confirming");
            await rpc.mine({ blocks: 1 });
            const outcome = await session.request<{ status: string; hash: Hex }>(route);
            assert.equal(outcome.status, "confirmed");
            assert.equal(outcome.hash, reply.hash);
          };
          return { ...session, perform, preflight, submit };
        }
        const [shop, source, customer] = await Promise.all(
          [seller, referrer, buyer].map(participant),
        );
        assert(shop && source && customer);
        await Promise.all([shop.signIn(), source.signIn()]);
        const draft = {
          status: "draft",
          mode: "meId",
          item: "Lunch",
          pickup: "Main entrance",
          price: 20,
          reward: 2,
          slots: 1,
          hours: 1,
          pickupMinutes: 5,
          holdSeconds: 15,
          deposit: 2,
        };
        const prepared = await shop.request<Funding>("/api/campaigns/prepare", {
          body: draft,
          key: "prepare-offer",
          consent: "checkout",
        });
        const campaign = prepared.terms.campaignId;
        assert.equal(prepared.transaction.value, String(2n * evmUnitsPerUmec));
        await shop.perform("fund", campaign);
        const link = await source.request<{ code: string; url: string }>(
          "/api/campaigns/" + campaign + "/links",
          { consent: "checkout", body: {}, key: "share-offer" },
        );
        const path = "/r/" + link.code;
        assert.equal(link.url, origin + path);
        const publicOffer = await customer.request<Awaited<ReturnType<Checkout["resolve"]>>>(path);
        assert(publicOffer.available);
        assert.equal(publicOffer.price, String(20n * evmUnitsPerUmec));
        assert.equal(publicOffer.mode, "meId");
        await customer.signIn();
        const quoteOptions = {
          body: { code: link.code, termsHash: prepared.permit.termsHash },
          consent: "checkout",
          key: "first-purchase",
        } as const;
        const before = await rpc.getBalance({ address: buyer.address });
        for (const [wallet, lookup, status, error] of [
          [buyer.address, "missing", 403, "ME_ID_MISSING"],
          [buyer.address, "mismatch", 403, "ME_ID_MISMATCH"],
          [buyer.address, "malformed", 503, "ME_ID_MALFORMED"],
          [buyer.address, "unavailable", 503, "ME_ID_UNAVAILABLE"],
          [referrer.address, "malformed", 503, "ME_ID_UNAVAILABLE"],
          [seller.address, "missing", 409, "ENROLLMENT_CHANGED"],
        ] as const) {
          failure = { wallet, status: lookup };
          assert.deepEqual(
            await customer.request("/api/orders/quote", { ...quoteOptions, status }),
            { error },
          );
        }
        failure = undefined;
        assert.deepEqual((await customer.request<Attempts>("/api/me/attempts")).items, []);
        assert.equal(await rpc.getTransactionCount({ address: buyer.address }), 0);
        assert.equal(await rpc.getBalance({ address: buyer.address }), before);
        const quote = await customer.request<Quote>("/api/orders/quote", quoteOptions);
        const orderId = quote.permit.orderId;
        const orderPath = "/api/orders/" + orderId;
        const call = await customer.preflight("pay", orderId);
        assert.deepEqual(call.transaction, quote.transaction);
        assert.deepEqual(await customer.submit(call.transaction, false), { code: 4001 });
        await customer.refresh();
        const attempts = await customer.request<Attempts>("/api/me/attempts");
        assert.equal(attempts.items.length, 1);
        assert.equal(attempts.items[0]?.submission, null);
        assert.equal((await customer.request<Order>(orderPath)).status, "awaitingPayment");
        assert.equal(await rpc.getBalance({ address: buyer.address }), before);
        assert.deepEqual(await customer.request("/api/orders/quote", quoteOptions), quote);
        await customer.perform("pay", orderId);
        await customer.refresh();
        assert.equal((await customer.request<Order>(orderPath)).status, "paid");
        await customer.request("/api/transactions/preflight/pay/" + orderId, {
          consent: "checkout",
          status: 409,
        });
        assert.equal(await rpc.getTransactionCount({ address: buyer.address }), 1);
        await shop.request(orderPath + "/ready", { body: {}, key: "order-ready" });
        await customer.perform("confirmPickup", orderId);
        await rpc.increaseTime({ seconds: 15 });
        await rpc.mine({ blocks: 1 });
        await source.perform("finalize", orderId);
        const outcome = await customer.request<Order>(orderPath);
        assert("credits" in outcome && outcome.status === "finalized");
        for (const credit of outcome.credits) {
          const session = credit.kind === "referralReward" ? source : shop;
          await session.perform("withdraw", credit.allocationId);
        }
        const share = await customer.request<{ publicId: string }>(orderPath + "/proof", {
          body: {},
          key: "share-receipt",
        });
        const publicReceipt = await source.request("/proof/" + share.publicId);
        const receipt = readPublicReceiptV1(publicReceipt, address);
        assert.equal(receipt.status, "finalized");
        assert.equal(receipt.mode, "meId");
        assert.equal(receipt.credits.filter((c) => c.withdrawn).length, 2);
        for (const value of [link.code, orderId, ...identities.values(), ...identities.keys()])
          assert(!JSON.stringify(receipt).includes(value));
        process.stdout.write(
          JSON.stringify({
            browser: "mobile-emulation",
            network: "local-anvil",
            wallet: "ephemeral fixture",
            identity: "fixture",
            rejectionRecovered: true,
            paidOnce: true,
            outcome: receipt.status,
            withdrawals: receipt.credits.length,
          }) + "\n",
        );
      },
    );
  } finally {
    checkout?.close();
  }
});
