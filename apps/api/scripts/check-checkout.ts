import QRCode from "qrcode";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keeperDeployment, runKeeper } from "./me/finalization.ts";
import { finalizeDue } from "./me/jobs.ts";
import { connect } from "./me/network.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mock } from "node:test";
import { readFile } from "node:fs/promises";
import { serve } from "@hono/node-server";
import { eligibilityMode, metaEarthTestnetId, orderReceipt } from "@novera/protocol";
import {
  createTestClient,
  defineChain,
  getAddress,
  http,
  keccak256,
  publicActions,
  walletActions,
  type Abi,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { withAnvil } from "../../../scripts/anvil.ts";
import { createApi } from "../src/app.ts";
import { reconcile } from "../src/ledger/sync.ts";
import { settlementReader } from "../src/checkout/chain.ts";
import { createCheckout } from "../src/checkout/service.ts";

// The API checks the network ID on every write. Run that same configuration on an
// isolated process with no upstream chain, externally configured keys or funding.
const chain = defineChain({ ...foundry, id: metaEarthTestnetId, name: "Local Anvil" });
const origin = "https://shop.example";
const account = () => privateKeyToAccount(generatePrivateKey());
const artifact = new URL(
  "../../../packages/contracts/out/NoveraSettlement.sol/NoveraSettlement.json",
  import.meta.url,
);
const { abi, bytecode } = JSON.parse(await readFile(artifact, "utf8")) as {
  abi: Abi;
  bytecode: { object: Hex };
};
type Checkout = ReturnType<typeof createCheckout>;
type Funding = Awaited<ReturnType<Checkout["prepare"]>>;
type Link = Awaited<ReturnType<Checkout["enroll"]>>;
type Quote = Awaited<ReturnType<Checkout["quote"]>>;

async function login(base: string, wallet: PrivateKeyAccount) {
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(base + "/api/" + path, {
      method: "POST",
      headers: { origin, "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
  const identity = { address: wallet.address, chainId: chain.id };
  const challenge = await post("auth/challenge", identity);
  assert.equal(challenge.status, 200);
  const { nonce, message } = (await challenge.json()) as { nonce: string; message: string };
  const verified = await post("auth/verify", {
    ...identity,
    nonce,
    signature: await wallet.signMessage({ message }),
  });
  assert.equal(verified.status, 200);
  const cookie = verified.headers.get("set-cookie")?.split(";")[0];
  assert(cookie);
  const { csrfToken } = (await verified.json()) as { csrfToken: string };
  const get = async <T>(path: string, status = 200): Promise<T> => {
    const response = await fetch(base + "/api/" + path, {
      headers: { cookie, "x-csrf-token": csrfToken },
      signal: AbortSignal.timeout(10_000),
    });
    const result = response.headers.get("content-type")?.startsWith("text/csv")
      ? await response.text()
      : await response.json();
    assert.equal(response.status, status, path + " " + JSON.stringify(result));
    assert.equal(response.headers.get("cache-control"), "no-store");
    return result as T;
  };
  const write = async <T>(path: string, key: string, body: unknown, status = 200): Promise<T> => {
    const response = await post(path, body, {
      cookie,
      "x-csrf-token": csrfToken,
      "idempotency-key": key,
    });
    const result = await response.json();
    assert.equal(
      response.status,
      status,
      path + " returned " + String(response.status) + " " + JSON.stringify(result),
    );
    return result as T;
  };
  return Object.assign(write, { get });
}

await withAnvil(chain.id, async (port) => {
  let omitReceiptLogs: Hex | undefined;
  let missingHead = false;
  const transport = http("http://127.0.0.1:" + String(port), {
    retryCount: 0,
    timeout: 5000,
    fetchFn: async (input, init) => {
      const response = await fetch(input, init);
      if ((omitReceiptLogs || missingHead) && typeof init?.body === "string") {
        const req = JSON.parse(init.body) as { id: number; method: string; params: unknown[] };
        if (missingHead && req.method === "eth_getBlockByNumber")
          return Response.json({ jsonrpc: "2.0", id: req.id, result: null });
        if (req.method === "eth_getTransactionReceipt" && req.params[0] === omitReceiptLogs) {
          const body = (await response.json()) as { result: { logs: unknown[] } };
          body.result.logs = [];
          return Response.json(body);
        }
      }
      return response;
    },
  });
  const client = createTestClient({
    chain,
    mode: "anvil",
    transport,
    cacheTime: 0,
    pollingInterval: 50,
  })
    .extend(publicActions)
    .extend(walletActions);
  const signer = account();
  const owner = account();
  const buyer = account();
  const referrer = account();
  const alternative = account();
  for (const wallet of [owner, buyer, alternative]) {
    await client.setBalance({ address: wallet.address, value: 10n ** 20n });
  }
  async function mined(hash: Hex) {
    const result = await client.waitForTransactionReceipt({ hash, timeout: 10_000 });
    assert.equal(result.status, "success");
    return result;
  }
  const deployment = await mined(
    await client.deployContract({
      account: owner,
      abi,
      bytecode: bytecode.object,
      args: [signer.address, eligibilityMode.wallet],
    }),
  );
  const address = deployment.contractAddress;
  assert(address);
  await assert.rejects(
    settlementReader(transport, address, buyer.address)(),
    /SETTLEMENT_MISMATCH/,
  );
  const code = await client.getCode({ address });
  assert(code);
  const pin = {
    contract: address,
    signer: signer.address,
    codeHash: keccak256(code),
    deployment: deployment.transactionHash,
    deploymentBlock: String(deployment.blockNumber),
  };
  const checkout = createCheckout({
    confirmations: 2,
    ledger: () => reconcile({ pin, transport, path: ":memory:", confirmations: 2 }),
    webOrigin: origin,
    transport,
    address,
    signer,
    path: ":memory:",
    read: settlementReader(transport, address, signer.address),
  });
  const app = createApi(origin, checkout);
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  try {
    await once(server, "listening");
    const bound = server.address();
    assert(bound && typeof bound !== "string");
    const base = "http://127.0.0.1:" + String(bound.port);
    const merchant = await login(base, owner);
    const recommend = await login(base, referrer);
    const other = await login(base, alternative);
    const order = await login(base, buyer);

    async function submit(wallet: PrivateKeyAccount, tx: Funding["transaction"]) {
      assert.equal(tx.chainId, chain.id);
      assert.equal(tx.from, wallet.address);
      assert.equal(tx.to, address);
      return mined(
        await client.sendTransaction({
          account: wallet,
          to: tx.to,
          value: BigInt(tx.value),
          data: tx.data,
        }),
      );
    }
    type Simulation = Awaited<ReturnType<Checkout["preflight"]>>;
    const simulate = async (
      session: typeof merchant,
      operation: string,
      id: Hex,
      expected: Funding["transaction"],
    ) => {
      const height = await client.getBlockNumber();
      const result = await session.get<Simulation>(
        "transactions/preflight/" + operation + "/" + id,
      );
      assert.equal(result.status, "simulated");
      assert.deepEqual(result.transaction, expected);
      assert(BigInt(result.gasLimit) >= BigInt(result.gasEstimate));
      assert(BigInt(result.feeReserveEvm) > 0n);
      assert.equal(
        BigInt(result.requiredBalanceEvm),
        BigInt(expected.value) + BigInt(result.feeReserveEvm),
      );
      assert.equal(await client.getBlockNumber(), height);
    };
    type Tracking = { trackingId: Hex };
    type Budget = Awaited<ReturnType<Checkout["funding"]>>;
    type Order = Awaited<ReturnType<Checkout["order"]>>;
    async function track(session: typeof merchant, operation: "fund" | "pay", id: Hex, hash: Hex) {
      const input = { operation, id, hash };
      const key = "tx-" + id;
      const result = await session<Tracking>("transactions", key, input);
      assert.deepEqual(Object.keys(result), ["trackingId"]);
      assert.deepEqual(await session("transactions", key, input), result);
      assert.deepEqual(await session("transactions", "retry-" + key, input), result);
      await session("transactions", key, { ...input, hash: deployment.transactionHash }, 409);
      const route = "transactions/" + result.trackingId;
      await other.get(route, 404);
      const receipt = await session.get<{ status: string; hash: Hex }>(route);
      assert.equal(receipt.status, "confirmed");
      assert.equal(receipt.hash, hash);
    }
    type Recovery = Awaited<ReturnType<Checkout["recover"]>>;
    type Attempts = ReturnType<Checkout["recoveryList"]>;
    const endsAt = String((await client.getBlock()).timestamp + 3600n);
    async function campaign(item: string, enroll: typeof recommend) {
      const body = {
        item,
        price: "20",
        reward: "2",
        slots: "5",
        endsAt,
        pickupSeconds: 300,
        holdSeconds: 5,
      };
      const draft = await merchant<Funding>("campaigns/prepare", "prepare-" + item, body);
      const route = "campaigns/" + draft.terms.campaignId + "/links";
      const refused = await enroll(route, "enroll-" + item, {}, 409);
      assert.deepEqual(refused, { error: "AWAITING_FUNDING" });
      await simulate(merchant, "fund", draft.terms.campaignId, draft.transaction);
      const funded = await submit(owner, draft.transaction);
      const id = draft.terms.campaignId;
      const recovery = "me/attempts/fund/" + id;
      const confirming = await merchant.get<Recovery>(recovery);
      assert.equal(confirming.status, "confirming");
      assert.equal(confirming.hash, funded.transactionHash);
      assert.equal(confirming.confirmations, "1");
      await recommend.get(recovery, 404);
      await merchant.get("me/attempts/pay/" + id, 404);
      const waiting = await enroll(route, "enroll-" + item, {}, 409);
      assert.deepEqual(waiting, { error: "AWAITING_FUNDING" });
      await client.mine({ blocks: 1 });
      const confirmed = await merchant.get<Recovery>(recovery);
      assert.equal(confirmed.status, "confirmed");
      assert.equal(confirmed.hash, funded.transactionHash);
      const budgetBeforeTracking = await merchant.get<Budget>("campaigns/" + id);
      assert.equal(budgetBeforeTracking.fundingReceipt?.transaction, funded.transactionHash);
      assert.equal(budgetBeforeTracking.fundingReceipt.confirmations, "2");
      await track(merchant, "fund", id, funded.transactionHash);
      const wrong = await merchant<Tracking>("transactions", "wrong-" + item, {
        operation: "fund",
        id,
        hash: deployment.transactionHash,
      });
      assert.deepEqual(await merchant.get("transactions/" + wrong.trackingId, 409), {
        error: "TRANSACTION_MISMATCH",
      });
      await order(
        "transactions",
        "wrong-" + item,
        { operation: "fund", id, hash: funded.transactionHash },
        404,
      );
      await order.get("campaigns/" + id, 404);
      const budget = await merchant.get<Budget>("campaigns/" + id);
      assert.equal(budget.deposit, "10");
      assert.equal(budget.price, body.price);
      assert.equal(budget.reward, body.reward);
      assert.equal(budget.endsAt, endsAt);
      assert.equal(budget.pickupSeconds, body.pickupSeconds);
      assert.equal(budget.holdSeconds, body.holdSeconds);
      assert.equal(budget.available, "10");
      const link = await enroll<Link>(route, "enroll-" + item, {});
      assert.equal(link.url, origin + "/r/" + link.code);
      assert.equal(link.qrUrl, link.url + "/qr.png");
      const whatsapp = new URL(link.whatsappUrl);
      assert.equal(whatsapp.origin, "https://wa.me");
      assert.deepEqual([...whatsapp.searchParams], [["text", link.url]]);
      const qr = await fetch(base + new URL(link.qrUrl).pathname + "?url=untrusted&code=other");
      assert.equal(qr.status, 200);
      assert.equal(qr.headers.get("content-type"), "image/png");
      assert.equal(qr.headers.get("cache-control"), "no-store");
      assert.deepEqual(
        Buffer.from(await qr.arrayBuffer()),
        await QRCode.toBuffer(link.url, {
          type: "png",
          width: 768,
          margin: 4,
          errorCorrectionLevel: "M",
        }),
      );
      assert.equal((await fetch(base + "/r/" + "a".repeat(32) + "/qr.png")).status, 404);
      assert.deepEqual((await merchant.get<Budget>("campaigns/" + id)).available, budget.available);
      const response = await fetch(base + new URL(link.url).pathname, {
        signal: AbortSignal.timeout(10_000),
      });
      assert.equal(response.status, 200);
      const preview = (await response.json()) as Awaited<ReturnType<Checkout["resolve"]>>;
      assert.equal(preview.item, item);
      assert.equal(preview.termsHash, draft.permit.termsHash);
      assert.equal(preview.available, true);
      return { code: link.code, termsHash: preview.termsHash };
    }
    const a = await campaign("Coffee", recommend);
    const b = await campaign("Tea", other);
    const activity = "referrals/" + a.code + "/activity";
    const opened = { consent: true, event: "open" };
    const started = { consent: true, event: "checkoutStarted" };
    await order(activity, "no-consent", { event: "open" }, 400);
    await order(activity, "wrong-consent", { ...opened, consent: false }, 400);
    await order(activity, "wrong-event", { ...opened, event: "paid" }, 400);
    await order(activity, "wrong-actor", { ...opened, wallet: owner.address }, 400);
    await merchant(activity, "own-campaign", opened, 403);
    await recommend(activity, "own-referral", opened, 403);
    await Promise.all([
      order(activity, "activity-a", opened),
      order(activity, "activity-b", opened),
    ]);
    await order(activity, "activity-a", opened);
    await order(activity, "activity-a", started, 409);
    await order(activity, "activity-c", started);
    const first = await order<Quote>("orders/quote", "quote-first", a);
    assert.equal(first.permit.referrer, referrer.address);
    const firstPath = "orders/" + first.permit.orderId;
    type History = Awaited<ReturnType<Checkout["history"]>>;
    const historyPath = firstPath + "/history";
    await order.get(historyPath, 409);
    await other.get(historyPath, 404);
    await order.get(historyPath + "?wallet=" + buyer.address, 400);
    const recoveryPath = "me/attempts/pay/" + first.permit.orderId;
    const unsubmitted = await order.get<Recovery>(recoveryPath);
    assert.equal(unsubmitted.status, "unseen");
    assert.equal(unsubmitted.hash, null);
    assert.equal(unsubmitted.confirmations, null);
    await order.get(recoveryPath + "?wallet=" + buyer.address, 400);
    await other.get(recoveryPath, 404);
    await merchant.get(recoveryPath, 404);
    await order.get("me/attempts/withdraw", 400);
    const history = await order.get<Attempts>("me/attempts/pay");
    assert.equal(history.wallet, buyer.address);
    assert.deepEqual(
      history.items.map((i) => i.id),
      [first.permit.orderId],
    );
    assert.equal((await order.get<Attempts>("me/attempts/fund")).items.length, 0);
    assert.equal((await merchant.get<Attempts>("me/attempts/fund")).items.length, 2);
    const campaignPath = "campaigns/" + first.permit.campaignId;
    assert.equal((await order.get<Order>(firstPath)).status, "awaitingPayment");
    const flight = "transactions/preflight/pay/" + first.permit.orderId;
    await other.get(flight, 404);
    await order.get(flight + "?value=0", 400);
    await simulate(order, "pay", first.permit.orderId, first.transaction);
    const unfunded = await recommend<Quote>("orders/quote", "low-funds", b);
    assert.deepEqual(
      await recommend.get("transactions/preflight/pay/" + unfunded.permit.orderId, 409),
      { error: "INSUFFICIENT_FUNDS" },
    );
    const missingHash = "0x" + "d".repeat(64);
    const missing = await order<Tracking>("transactions", "pending-order", {
      operation: "pay",
      id: first.permit.orderId,
      hash: missingHash,
    });
    const pendingPath = "transactions/" + missing.trackingId;
    assert.equal((await order.get<{ status: string }>(pendingPath)).status, "unseen");
    assert.deepEqual(await order.get(flight, 409), { error: "CHECK_SUBMITTED_TRANSACTION" });
    const recovered = await (
      await login(base, buyer)
    ).get<ReturnType<Checkout["attempts"]>>("me/attempts");
    assert.equal(recovered.items.length, 1);
    assert.equal(recovered.items[0]?.id, first.permit.orderId);
    assert.equal(recovered.items[0].submission?.trackingId, missing.trackingId);
    assert.equal(recovered.items[0].deadline, first.permit.deadline);
    for (const hidden of [
      first.signature,
      first.permit.buyerTag,
      first.permit.nonce,
      referrer.address,
      a.code,
    ])
      assert(!JSON.stringify(recovered).includes(hidden));
    const links = await recommend.get<ReturnType<Checkout["links"]>>("me/links");
    assert.equal(links.items.length, 1);
    assert.equal(links.items[0]?.code, a.code);
    assert.equal(links.items[0].url, origin + "/r/" + a.code);
    const savedLink = "me/links/" + links.items[0].campaignId;
    const details = await recommend.get<Awaited<ReturnType<Checkout["linkDetails"]>>>(savedLink);
    assert.equal(details.reason, null);
    assert.equal(details.remainingSlots, "5");
    assert.equal(details.reward, "2");
    assert(!JSON.stringify(details).includes(a.code));
    assert(!Object.hasOwn(details, "pickupNote"));
    await merchant.get(savedLink, 404);
    await order.get(savedLink, 404);
    await recommend.get(savedLink + "?wallet=" + referrer.address, 400);
    assert.equal((await order.get<ReturnType<Checkout["links"]>>("me/links")).items.length, 0);
    await other.get("me/attempts?wallet=" + buyer.address, 400);
    assert.equal(
      (await other.get<ReturnType<Checkout["attempts"]>>("me/attempts")).items.length,
      0,
    );
    assert.equal((await order.get<Recovery>(recoveryPath)).status, "unseen");
    const payment = await submit(buyer, first.transaction);
    await order.get(historyPath, 409);
    const replacing = await order.get<Recovery>(recoveryPath);
    assert.equal(replacing.status, "confirming");
    assert.equal(replacing.hash, payment.transactionHash);
    assert.equal((await order.get<Order>(firstPath)).confirmationState, "confirming");
    await merchant(firstPath + "/ready", "mark-ready", {}, 409);
    assert.equal((await order.get<{ status: string }>(pendingPath)).status, "confirming");
    await client.mine({ blocks: 1 });
    const replacement = await order.get<{ status: string; hash: string; submittedHash: string }>(
      pendingPath,
    );
    assert.equal(replacement.status, "confirmed");
    assert.equal(replacement.hash, payment.transactionHash);
    const checked = await order.get<Recovery>(recoveryPath);
    assert.equal(checked.status, "confirmed");
    assert.equal(checked.hash, payment.transactionHash);
    assert(!JSON.stringify(checked).includes(first.signature));
    assert.equal(replacement.submittedHash, missingHash);
    await track(order, "pay", first.permit.orderId, payment.transactionHash);
    await other.get(firstPath, 404);
    assert.equal((await merchant.get<Budget>(campaignPath)).reserved, "2");
    await order(firstPath + "/ready", "wrong-ready", {}, 403);
    await order(firstPath + "/proof", "premature", {}, 409);
    const prepared = await merchant<{ readyAt: string }>(firstPath + "/ready", "mark-ready", {});
    assert.deepEqual(await merchant(firstPath + "/ready", "mark-again", {}), prepared);
    const active = await order.get<Order>(firstPath);
    assert.equal(active.readyAt, prepared.readyAt);
    const paidHistory = await order.get<History>(historyPath);
    assert.deepEqual(
      paidHistory.timeline.map((e) => e.name),
      ["OrderPaid"],
    );
    assert.equal(paidHistory.timeline[0]?.transaction, payment.transactionHash);
    assert.deepEqual(await recommend.get<History>(historyPath), paidHistory);
    assert.deepEqual(await merchant.get<History>(historyPath), paidHistory);
    type Dashboard = Awaited<ReturnType<Checkout["dashboard"]>>;
    const sellerOverview = await merchant.get<Dashboard>("me/dashboard/seller");
    assert.equal(
      sellerOverview.campaigns.find((c) => c.campaignId === first.permit.campaignId)?.endsAt,
      endsAt,
    );
    assert(
      sellerOverview.orders.some(
        (o) => o.orderId === first.permit.orderId && o.readyAt === prepared.readyAt,
      ),
    );
    for (const reader of [order, recommend, other]) {
      const view = await reader.get<Dashboard>("me/dashboard/seller");
      assert.deepEqual(view.campaigns, []);
      assert.deepEqual(view.orders, []);
    }
    const referral = await recommend.get<Dashboard>("me/dashboard/referrer");
    assert.deepEqual(referral.campaigns, []);
    assert(referral.orders.some((o) => o.orderId === first.permit.orderId));
    assert.equal((await recommend.get<Order>(firstPath)).pickupNote, null);
    assert.deepEqual(
      active.actions.map((a) => a.method),
      ["confirmPickup", "cancel"],
    );
    assert.deepEqual((await recommend.get<Order>(firstPath)).actions, []);
    assert.deepEqual(await order("orders/quote", "quote-first", a), first);
    assert.deepEqual(await order("orders/quote", "quote-second", b, 409), {
      error: "REWARD_PENDING",
    });

    const actionTracking = async (session: typeof order, operation: string, id: Hex, hash: Hex) => {
      const input = { operation, id, hash };
      const { trackingId } = await session<Tracking>("transactions", "action-" + hash, input);
      const path = "transactions/" + trackingId;
      const view = await session.get<{ status: string; operation: string; hash: Hex; id: Hex }>(
        path,
      );
      assert.equal(view.status, "confirming");
      assert.equal(view.operation, operation);
      assert.equal(view.hash, hash);
      assert.equal(view.id, id);
      await (session === merchant ? order : merchant).get(path, 404);
      return path;
    };
    const execute = async (
      session: typeof order,
      wallet: PrivateKeyAccount,
      path: string,
      method: string,
    ) => {
      const view = await session.get<Order>(path);
      const call = view.actions.find((a) => a.method === method);
      assert(call, method + " unavailable");
      const target = ("0x" + call.transaction.data.slice(-64)) as Hex;
      await simulate(session, method, target, call.transaction);
      const mined = await submit(wallet, call.transaction);
      await actionTracking(session, method, target, mined.transactionHash);
      return mined;
    };
    const waitingPickup = await order<Tracking>("transactions", "unknown-pickup", {
      operation: "confirmPickup",
      id: first.permit.orderId,
      hash: missingHash,
    });
    const pickupRoute = "transactions/" + waitingPickup.trackingId;
    assert.equal((await order.get<{ status: string }>(pickupRoute)).status, "unseen");
    const pickup = await execute(order, buyer, firstPath, "confirmPickup");
    const repriced = await order.get<{ status: string; submittedHash: Hex; hash: Hex }>(
      pickupRoute,
    );
    assert.equal(repriced.status, "confirming");
    assert.equal(repriced.hash, pickup.transactionHash);
    assert.equal(repriced.submittedHash, missingHash);
    const wrongAction = {
      operation: "cancel",
      id: first.permit.orderId,
      hash: pickup.transactionHash,
    };
    await merchant("transactions", "wrong-buyer", wrongAction, 403);
    const wrongTracking = await order<Tracking>("transactions", "wrong-method", wrongAction);
    assert.deepEqual(await order.get("transactions/" + wrongTracking.trackingId, 409), {
      error: "TRANSACTION_MISMATCH",
    });
    const submitted = await order.get<ReturnType<Checkout["actions"]>>("me/actions");
    assert(
      submitted.items.some(
        (item) => item.operation === "confirmPickup" && item.hash === pickup.transactionHash,
      ),
    );
    assert.deepEqual((await order.get<Order>(firstPath)).actions, []);
    await execute(merchant, owner, firstPath, "refund");
    assert.equal((await merchant.get<Budget>(campaignPath)).available, "10");
    await merchant(firstPath + "/ready", "late-ready", {}, 409);
    await merchant(firstPath + "/proof", "not-buyer", {}, 403);
    assert.deepEqual(await order(firstPath + "/proof", "share-proof", {}, 409), {
      error: "RESOLUTION_CONFIRMING",
    });
    await client.mine({ blocks: 1 });
    const shared = await order<{ publicId: string }>(firstPath + "/proof", "share-proof", {});
    assert.deepEqual(await order(firstPath + "/proof", "share-again", {}), shared);
    const permalink = base + "/proof/" + shared.publicId;
    assert.equal((await order.get<{ publicId: string }>(firstPath)).publicId, shared.publicId);
    for (const reader of [merchant, recommend]) {
      assert(!Object.hasOwn(await reader.get<Order>(firstPath), "publicId"));
    }
    const publicRead = async () => {
      const response = await fetch(permalink);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const body = await response.text();
      for (const value of [
        buyer.address,
        owner.address,
        referrer.address,
        first.permit.orderId,
        first.permit.linkCommitment,
        a.code,
        "pickupNote",
        "nonce",
        "actions",
      ])
        assert(!body.includes(value));
      return JSON.parse(body) as Awaited<ReturnType<Checkout["proof"]>>;
    };
    assert.equal((await publicRead()).credits[0]?.withdrawn, null);
    type Statement = Awaited<ReturnType<NonNullable<Checkout["statement"]>>>;
    const statement = () => order.get<Statement>("me/settlement");
    const beforeWithdrawal = await client.snapshot();
    await execute(order, buyer, firstPath, "withdraw");
    assert.equal((await publicRead()).credits[0]?.withdrawn, null);
    await client.mine({ blocks: 1 });
    assert((await publicRead()).credits[0]?.withdrawn);
    const paid = await statement();
    assert(paid.credits[0]?.withdrawal);
    assert.equal(paid.stale, false);
    assert.equal(paid.requiredConfirmations, 2);
    missingHead = true;
    assert.deepEqual(await order.get("me/settlement", 503), {
      error: "CHAIN_UNAVAILABLE",
      stale: true,
      lastSyncedBlock: paid.block,
    });
    missingHead = false;
    await client.revert({ id: beforeWithdrawal });
    await client.mine({ blocks: 2 });
    assert.equal((await publicRead()).credits[0]?.withdrawn, null);
    const rolledBack = await statement();
    assert.equal(rolledBack.block, paid.block);
    assert.notEqual(rolledBack.hash, paid.hash);
    assert.equal(rolledBack.credits[0]?.withdrawal, null);
    assert.equal(rolledBack.credits[0].withdraw?.method, "withdraw");
    const refundPaid = await execute(order, buyer, firstPath, "withdraw");
    await client.mine({ blocks: 1 });
    // The transaction still appears in its block and the log query still
    // returns a withdrawal. A contradictory receipt must stop publication.
    omitReceiptLogs = refundPaid.transactionHash;
    const unavailable = await fetch(permalink);
    assert.equal(unavailable.status, 503);
    omitReceiptLogs = undefined;
    const proof = await publicRead();
    assert.equal(proof.requiredConfirmations, 2);
    assert.equal(proof.confirmedThrough, String(refundPaid.blockNumber));
    assert.equal(proof.credits[0]?.withdrawn, refundPaid.transactionHash);
    assert.equal(proof.status, "refunded");
    const privateHistory = await order.get<History>(historyPath);
    assert.deepEqual(
      privateHistory.timeline.map(({ kind, ...event }) => {
        assert.equal(
          kind,
          ["Withdrawal", "CreditIssued"].includes(event.name) ? "buyerRefund" : null,
        );
        return event;
      }),
      proof.timeline,
    );
    for (const secret of [
      a.code,
      shared.publicId,
      buyer.address,
      owner.address,
      referrer.address,
      first.signature,
    ])
      assert(!JSON.stringify(privateHistory).includes(secret));
    assert.deepEqual(
      proof.timeline.map((e: { name: string }) => e.name),
      ["OrderPaid", "PickupConfirmed", "CreditIssued", "OrderResolved", "Withdrawal"],
    );
    await recommend(firstPath + "/proof/revoke", "unauthorized", {}, 403);
    await order(firstPath + "/proof/revoke", "remove-proof", {});
    assert.equal((await order.get<{ publicId: string | null }>(firstPath)).publicId, null);
    assert.equal((await fetch(permalink)).status, 404);
    await order(firstPath + "/proof", "share-proof", {});
    assert.equal((await fetch(permalink)).status, 404);
    assert.deepEqual((await order.get<Order>(firstPath)).actions, []);
    const second = await order<Quote>("orders/quote", "quote-second", b);
    assert.equal(second.permit.referrer, alternative.address);
    await submit(buyer, second.transaction);
    const secondPath = "orders/" + second.permit.orderId;
    await execute(order, buyer, secondPath, "confirmPickup");
    const dir = await mkdtemp(join(tmpdir(), "novera-jobs-"));
    const keeper = account();
    await client.setBalance({ address: keeper.address, value: 10n ** 20n });
    const options = {
      contract: address,
      account: keeper,
      client: connect(transport),
      maxGasPrice: 10n ** 11n,
      path: join(dir, "keeper.sqlite"),
    };
    const due = [second.permit.orderId];
    const manualPath = "transactions/preflight/finalize/" + second.permit.orderId;
    // The first referrer is unrelated to this order.
    await client.setBalance({ address: referrer.address, value: 10n ** 20n });
    await recommend.get(secondPath, 404);
    assert.deepEqual(await recommend.get(manualPath, 409), { error: "CALL_REVERTED" });
    assert.equal((await finalizeDue(options, due)).skipped, 1);
    await client.increaseTime({ seconds: 5 });
    await client.mine({ blocks: 1 });
    const target = keeperDeployment({
      NOVERA_SETTLEMENT_ADDRESS: address,
      NOVERA_PERMIT_SIGNER_ADDRESS: pin.signer,
      NOVERA_DEPLOYMENT_TX: pin.deployment,
      NOVERA_DEPLOYMENT_BLOCK: pin.deploymentBlock,
      NOVERA_RUNTIME_CODE_HASH: pin.codeHash,
    });
    const job = {
      target,
      transport,
      checkpoint: (await client.getBlock({ blockNumber: 1n })).hash,
      ledgerPath: join(dir, "snapshot.sqlite"),
      journalPath: options.path,
      maxGasPrice: options.maxGasPrice,
    };
    // The latest block has reached maturity. The confirmed block has not.
    assert.equal((await runKeeper(job)).mature, 0);
    await client.mine({ blocks: 1 });
    const dry = await runKeeper(job);
    assert.equal(dry.mature, 1);
    assert.equal(dry.broadcastEnabled, false);
    assert.equal(dry.contract, getAddress(address));
    for (const participant of [signer, owner, buyer, alternative]) {
      await assert.rejects(
        runKeeper({ ...job, account: participant }),
        /SEPARATE_KEEPER_KEY_REQUIRED/,
      );
    }
    await assert.rejects(
      runKeeper({ ...job, account: keeper, target: { ...target, expectedMode: 1 } }),
      /LEDGER_MISMATCH/,
    );
    assert.equal(await client.getTransactionCount({ address: keeper.address }), 0);
    const mature = await client.snapshot();
    const beforeKeeper = await client.snapshot();
    try {
      const finalized = await runKeeper({ ...job, account: keeper });
      assert("sent" in finalized && finalized.sent === 1);
      assert.equal((await finalizeDue(options, [...due, ...due])).skipped, 1);
      assert.equal((await finalizeDue(options, due)).skipped, 1);
      assert.equal((await order.get<Order>(secondPath)).status, "finalized");
      assert.equal(await client.getTransactionCount({ address: keeper.address }), 1);
      const original = await order.get<Order>(secondPath);
      assert("resolution" in original && original.resolution);
      const orphan = original.resolution.transaction;
      const retryAt = (await client.getBlock()).timestamp + 31n;
      await client.revert({ id: beforeKeeper });
      assert.equal((await order.get<Order>(secondPath)).status, "holding");
      assert.equal((await finalizeDue(options, due)).deferred, 1);

      mock.timers.enable({ apis: ["Date"], now: Number(retryAt) * 1000 });
      try {
        await client.setNextBlockTimestamp({ timestamp: retryAt });
        await client.mine({ blocks: 1 });
        // If a replacement used this nonce, never choose a fresh one.
        const competing = await client.snapshot();
        await mined(
          await client.sendTransaction({ account: keeper, to: owner.address, value: 1n }),
        );
        assert.equal((await finalizeDue(options, due)).deferred, 1);
        assert.equal(await client.getTransactionCount({ address: keeper.address }), 1);
        await client.revert({ id: competing });
        assert.equal((await finalizeDue(options, due)).sent, 1);
        const recovered = await order.get<Order>(secondPath);
        assert("resolution" in recovered && recovered.resolution);
        assert.equal(recovered.resolution.transaction, orphan);
        assert.equal(recovered.credits.length, 2);
        assert.equal((await finalizeDue(options, due)).skipped, 1);
        assert.equal(await client.getTransactionCount({ address: keeper.address }), 1);
      } finally {
        mock.timers.reset();
      }
    } finally {
      await client.revert({ id: mature });
      await rm(dir, { recursive: true, force: true });
    }
    const beforeRelay = await client.snapshot();
    try {
      const relay = JSON.parse(
        await readFile(
          new URL("../FinalizationRelay.sol/FinalizationRelay.json", artifact),
          "utf8",
        ),
      ) as { abi: Abi; bytecode: { object: Hex } };
      const { contractAddress } = await mined(
        await client.deployContract({
          abi: relay.abi,
          bytecode: relay.bytecode.object,
          account: owner,
        }),
      );
      assert(contractAddress);
      const forwarded = await mined(
        await client.writeContract({
          abi: relay.abi,
          address: contractAddress,
          account: owner,
          functionName: "settle",
          args: [address, second.permit.orderId],
        }),
      );
      assert.equal(forwarded.logs.length, 4);
      const ledger = await reconcile({ pin, transport, path: ":memory:", confirmations: 1 });
      const settled = ledger.receipts.find((r) => r.orderId === second.permit.orderId);
      assert.equal(settled?.resolution?.actor, getAddress(contractAddress));
      assert.equal(settled.credits[1]?.payee, alternative.address);
      assert.equal(ledger.creditLiability, 22n);
    } finally {
      await client.revert({ id: beforeRelay });
    }
    const manual = await recommend.get<Simulation>(manualPath);
    assert.equal(manual.transaction.from, referrer.address);
    assert.equal(manual.transaction.value, "0");
    const finalizedByHelper = await submit(referrer, manual.transaction);
    await actionTracking(
      recommend,
      "finalize",
      second.permit.orderId,
      finalizedByHelper.transactionHash,
    );
    await recommend.get(secondPath, 404);
    await recommend.get(manualPath, 409);
    assert.equal(
      (await merchant.get<Budget>("campaigns/" + second.permit.campaignId)).finalized,
      "2",
    );
    assert.deepEqual(await order("orders/quote", "quote-repeat", a, 409), {
      error: "REWARD_ALREADY_EARNED",
    });
    const logs = await client.getLogs({
      address,
      fromBlock: deployment.blockNumber,
      toBlock: "latest",
    });
    const refunded = orderReceipt(chain.id, address, first.permit.orderId, logs);
    const finalized = orderReceipt(chain.id, address, second.permit.orderId, logs);
    assert.equal(refunded?.status, "refunded");
    assert.equal(finalized?.status, "finalized");
    assert.equal(finalized.credits[1]?.payee, alternative.address);
    assert.equal(finalized.credits[1].amount, "2");
    assert.equal(finalized.credits[1].withdrawn, null);
    await execute(merchant, owner, secondPath, "withdraw");
    await execute(other, alternative, secondPath, "withdraw");
    const settled = await order.get<Order>(secondPath);
    assert("credits" in settled && settled.credits.every((credit) => credit.withdrawn !== null));
    const close = (await merchant.get<Budget>(campaignPath)).actions[0];
    assert(close);
    assert.equal(close.method, "close");
    await simulate(merchant, "close", first.permit.campaignId, close.transaction);
    const closed = await submit(owner, close.transaction);
    const closing = await actionTracking(
      merchant,
      "close",
      first.permit.campaignId,
      closed.transactionHash,
    );
    const reclaim = (await merchant.get<Budget>(campaignPath)).actions[0];
    assert(reclaim);
    assert.equal(reclaim.method, "reclaimAvailable");
    await simulate(merchant, "reclaimAvailable", first.permit.campaignId, reclaim.transaction);
    const reclaimed = await submit(owner, reclaim.transaction);
    await actionTracking(
      merchant,
      "reclaimAvailable",
      first.permit.campaignId,
      reclaimed.transactionHash,
    );
    assert.equal((await merchant.get<{ status: string }>(closing)).status, "confirmed");
    const missingReclaim = await merchant<Tracking>("transactions", "unknown-reclaim", {
      operation: "reclaimAvailable",
      id: first.permit.campaignId,
      hash: missingHash,
    });
    assert.equal(
      (await merchant.get<{ status: string }>("transactions/" + missingReclaim.trackingId)).status,
      "unseen",
    );
    assert.equal((await merchant.get<Budget>(campaignPath)).reclaimed, "10");
    await client.mine({ blocks: 1 });
    const report = await merchant.get<Statement>("me/settlement");
    assert.equal(report.campaigns.length, 2);
    const refundStatement = await order.get<Statement>("me/settlement");
    const buyerCredit = refundStatement.credits[0];
    assert(buyerCredit && buyerCredit.kind === "buyerRefund");
    assert.equal(buyerCredit.withdrawal?.transaction, refundPaid.transactionHash);
    assert.equal(buyerCredit.withdrawn, buyerCredit.withdrawal.transaction);
    assert.equal(buyerCredit.withdraw, null);
    assert.equal(
      buyerCredit.issued.transaction,
      refundStatement.orders[0]?.resolution?.transaction,
    );
    assert.equal(refundStatement.orders[0]?.payment.transaction, payment.transactionHash);
    assert.equal(refundStatement.campaigns.length, 0);
    assert.equal(
      report.credits.find((c) => c.kind === "budgetReclaim")?.issued.transaction,
      reclaimed.transactionHash,
    );
    const [coffee, tea] = report.campaigns;
    assert(coffee && tea);
    assert.deepEqual(coffee.activity, { optInOpens: 1, optInStarts: 1 });
    assert.deepEqual(tea.activity, { optInOpens: 0, optInStarts: 0 });
    assert.equal(coffee.metrics.buyerWithdrawals, 1);
    assert.equal(coffee.metrics.rewardCostPerKeptOrder, null);
    assert.equal(tea.metrics.rewardWithdrawals, 1);
    assert.equal(tea.metrics.sellerWithdrawals, 1);
    assert.equal(report.metrics.paid, 2);
    assert.equal(report.metrics.finalized, 1);
    assert.deepEqual(report.metrics.retainedSalesPerRewardUnit, {
      numerator: "20",
      denominator: "2",
    });
    assert.equal((await fetch(base + "/api/me/settlement.csv")).status, 401);
    await order.get("me/settlement.csv", 403);
    const csv = await merchant.get<string>("me/settlement.csv");
    const lines = csv.trim().split("\r\n");
    assert.equal(lines.length, 3);
    const [fields, firstRow, secondRow] = lines;
    assert(fields && firstRow && secondRow);
    assert(lines.every((line) => line.split(",").length === fields.split(",").length));
    assert(firstRow.includes(",1,1,1,1,0,0,1,0,1,0,0,0,0,,,"));
    assert(secondRow.includes(",0,0,1,1,0,0,0,1,0,1,1,20,2,2/1,20/2,"));
    for (const hidden of [
      a.code,
      b.code,
      buyer.address,
      owner.address,
      referrer.address,
      alternative.address,
      first.permit.orderId,
    ])
      assert(!csv.includes(hidden));
    process.stdout.write(
      JSON.stringify({
        network: "local-anvil",
        fundedCampaigns: 2,
        orders: [refunded.status, finalized.status],
        repeat: "REWARD_ALREADY_EARNED",
      }) + "\n",
    );
  } finally {
    server.close();
    await once(server, "close");
    checkout.close();
  }
});
