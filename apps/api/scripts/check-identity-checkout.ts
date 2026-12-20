import assert from "node:assert/strict";
import { mock } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  campaignInput,
  checkoutAbi,
  eligibilityMode,
  metaEarthTestnetId,
  type SettlementAction,
} from "@novera/protocol";
import {
  createTestClient,
  defineChain,
  http,
  keccak256,
  zeroHash,
  publicActions,
  walletActions,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { withAnvil } from "../../../scripts/anvil.ts";
import { deploymentPin } from "../src/ledger/hub.ts";
import { reconcile } from "../src/ledger/sync.ts";
import { settlementReader } from "../src/checkout/chain.ts";
import { createCheckout } from "../src/checkout/service.ts";
import { identityPolicy } from "../src/identity/policy.ts";
import type { ResolveIdentity } from "../src/identity/hub.ts";

// Separate local deployment. Only the identity provider is replaced by a fixture.
const chain = defineChain({ ...foundry, id: metaEarthTestnetId, name: "Local identity checkout" });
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
  const dir = await mkdtemp(join(tmpdir(), "novera-id-"));
  const path = join(dir, "orders.sqlite");
  const transport = http("http://127.0.0.1:" + String(port), { retryCount: 0 });
  const rpc = createTestClient({
    mode: "anvil",
    chain,
    transport,
    cacheTime: 0,
    pollingInterval: 50,
  })
    .extend(publicActions)
    .extend(walletActions);
  const signer = account(),
    seller = account(),
    branch = account(),
    other = account(),
    buyer = account(),
    alternate = account(),
    ref = account(),
    duplicate = account();
  const key = generatePrivateKey();
  for (const w of [seller, branch, other, buyer, alternate])
    await rpc.setBalance({ address: w.address, value: 10n ** 20n });
  const identities = new Map<Address, string>([
    [seller.address, "private-shop-a"],
    [branch.address, "private-shop-a"],
    [other.address, "private-shop-b"],
    [buyer.address, "private-customer"],
    [alternate.address, "private-customer"],
    [ref.address, "private-referrer"],
    [duplicate.address, "private-referrer"],
  ]);
  let outage = false;
  const resolve: ResolveIdentity = (address) => {
    if (outage) return Promise.reject(Error("Identity service timeout"));
    const did = identities.get(address);
    return Promise.resolve(did ? { status: "linked", did } : { status: "missing" });
  };
  const mined = async (hash: Hex, success = true) => {
    const receipt = await rpc.waitForTransactionReceipt({ hash, timeout: 10000 });
    assert.equal(receipt.status, success ? "success" : "reverted");
    return receipt;
  };
  const deployed = await mined(
    await rpc.deployContract({
      abi,
      bytecode: bytecode.object,
      account: seller,
      args: [signer.address, eligibilityMode.meId],
    }),
  );
  const address = deployed.contractAddress;
  assert(address);
  await assert.rejects(
    settlementReader(transport, address, signer.address)(),
    /SETTLEMENT_MISMATCH/,
  );
  const checkpoint = (await rpc.getBlock({ blockNumber: 1n })).hash;
  const code = await rpc.getCode({ address });
  assert(code);
  const codeHash = keccak256(code);
  const pin = deploymentPin(
    {
      NOVERA_DEPLOYMENT_TX: deployed.transactionHash,
      NOVERA_DEPLOYMENT_BLOCK: String(deployed.blockNumber),
      NOVERA_RUNTIME_CODE_HASH: codeHash,
    },
    address,
    signer.address,
    1,
  );
  const config = { transport, path: join(dir, "ledger.sqlite"), pin, confirmations: 1, checkpoint };
  await assert.rejects(reconcile(config), /LEDGER_MISMATCH/);
  await assert.rejects(
    settlementReader(transport, address, signer.address, 1, { checkpoint, codeHash: zeroHash })(),
    /SETTLEMENT_MISMATCH/,
  );
  await assert.rejects(
    settlementReader(transport, address, signer.address, 1, { checkpoint: zeroHash, codeHash })(),
    /CHAIN_UNAVAILABLE/,
  );
  const setup = {
    transport,
    address,
    webOrigin: "https://shop.example",
    signer,
    path,
    ledger: () => reconcile({ ...config, expectedMode: eligibilityMode.meId }),
    read: settlementReader(transport, address, signer.address, eligibilityMode.meId, {
      checkpoint,
      codeHash,
    }),
  };
  const open = (secret?: Hex) =>
    createCheckout({ ...setup, identity: identityPolicy(address, secret, resolve) });
  let api = open(key);
  const recovered = createCheckout({
    ...setup,
    path: ":memory:",
    identity: identityPolicy(address, undefined, resolve),
  });
  try {
    const campaign = campaignInput.parse({
      item: "Lunch",
      pickupNote: "North entrance",
      price: "20",
      reward: "2",
      slots: "5",
      endsAt: String((await rpc.getBlock()).timestamp + 3600n),
      pickupSeconds: 90,
      holdSeconds: 5,
    });
    const pay = async (
      wallet: PrivateKeyAccount,
      tx: { data: Hex; value: string },
      success = true,
    ) =>
      mined(
        await rpc.sendTransaction({
          account: wallet,
          to: address,
          data: tx.data,
          value: BigInt(tx.value),
          gas: 650000n,
        }),
        success,
      );
    const act = async (
      wallet: PrivateKeyAccount,
      functionName: "confirmPickup" | "refund" | "withdraw" | "finalize",
      id: Hex,
    ) =>
      mined(
        await rpc.writeContract({
          account: wallet,
          address,
          abi: checkoutAbi,
          functionName,
          args: [id],
        }),
      );
    async function fund(owner: PrivateKeyAccount, label: string, draft = campaign) {
      const terms = await api.prepare(owner.address, "fund-" + label, draft);
      assert.equal(terms.terms.mode, 1);
      await pay(owner, terms.transaction);
      const id = terms.terms.campaignId;
      const { code } = await api.enroll(ref.address, "link-" + label, id);
      const preview = await api.resolve(code);
      assert.equal(preview.mode, "meId");
      return {
        id,
        scope: terms.terms.merchantScope,
        input: { code, termsHash: terms.permit.termsHash },
      };
    }
    type Quote = Awaited<ReturnType<typeof api.quote>>;
    async function compete(
      first: PrivateKeyAccount,
      winning: Quote,
      second: PrivateKeyAccount,
      losing: Quote,
    ) {
      // Both calls must be valid against exactly the same starting state.
      const [flightA, flightB] = await Promise.all([
        api.preflight(first.address, "pay", winning.permit.orderId),
        api.preflight(second.address, "pay", losing.permit.orderId),
      ]);
      assert.equal(flightA.blockHash, flightB.blockHash);
      const before = await setup.ledger();
      const balance = (who: PrivateKeyAccount) => rpc.getBalance({ address: who.address });
      const [balanceA, balanceB] = await Promise.all([balance(first), balance(second)]);
      const send = (wallet: PrivateKeyAccount, quote: Quote, gasPrice: bigint) =>
        rpc.sendTransaction({
          account: wallet,
          to: address,
          gas: 650000n,
          gasPrice,
          value: BigInt(quote.transaction.value),
          data: quote.transaction.data,
        });
      await rpc.setAutomine(false);
      try {
        // Specify fee order and queue both payments before mining one block.
        const aHash = await send(first, winning, 3_000_000_000n);
        const bHash = await send(second, losing, 2_000_000_000n);
        await rpc.mine({ blocks: 1 });
        const [a, b] = await Promise.all([mined(aHash), mined(bHash, false)]);
        assert.equal(a.blockHash, b.blockHash);
        assert.equal(a.blockNumber, before.height + 1n);
        assert.equal(b.logs.length, 0);
        assert.equal(
          balanceA - (await balance(first)),
          BigInt(winning.transaction.value) + a.gasUsed * a.effectiveGasPrice,
        );
        assert.equal(balanceB - (await balance(second)), b.gasUsed * b.effectiveGasPrice);
        const after = await setup.ledger();
        assert.equal(after.paymentEscrow - before.paymentEscrow, BigInt(winning.transaction.value));
        assert.equal(after.receipts.length, before.receipts.length + 1);
        assert.equal(after.receipts.at(-1)?.orderId, winning.permit.orderId);
        assert.equal(
          after.receipts.some((r) => r.orderId === losing.permit.orderId),
          false,
        );
        const held = (ledger: typeof after) =>
          ledger.campaigns.reduce((sum, c) => sum + c.reserved, 0n);
        assert.equal(held(after) - held(before), BigInt(winning.permit.reward));
        await assert.rejects(
          api.preflight(second.address, "pay", losing.permit.orderId),
          /CALL_REVERTED/,
        );
        const { trackingId } = await api.track(second.address, "lost-" + bHash, {
          operation: "pay",
          id: losing.permit.orderId,
          hash: bHash,
        });
        const tracked = await api.tracked(second.address, trackingId);
        assert.equal(tracked.status, "reverted");
        assert.equal(tracked.hash, bHash);
      } finally {
        await rpc.setAutomine(true);
      }
    }

    const a = await fund(seller, "first");
    const b = await fund(branch, "second");
    const c = await fund(other, "third");
    assert.equal(a.scope, b.scope);
    assert.notEqual(a.scope, c.scope);
    await assert.rejects(api.enroll(branch.address, "same-shop", a.id), /SELF_REFERRAL/);
    await assert.rejects(api.quote(duplicate.address, "same-ref", a.input), /SELF_REFERRAL/);
    await assert.rejects(api.quote(branch.address, "same-seller", a.input), /SELF_REFERRAL/);
    await assert.rejects(api.quote(account().address, "unlinked", a.input), /ME_ID_MISSING/);
    const [one, two, independent] = await Promise.all([
      api.quote(buyer.address, "order-a", a.input),
      api.quote(alternate.address, "order-b", b.input),
      api.quote(alternate.address, "order-c", c.input),
    ]);
    assert.equal(one.permit.buyerTag, two.permit.buyerTag);
    assert.notEqual(two.permit.buyerTag, independent.permit.buyerTag);
    await api.preflight(buyer.address, "pay", one.permit.orderId);
    const original = identities.get(buyer.address);
    assert(original);
    identities.set(buyer.address, "changed-test-account");
    await assert.rejects(
      api.preflight(buyer.address, "pay", one.permit.orderId),
      /ENROLLMENT_CHANGED/,
    );
    identities.set(buyer.address, original);
    await compete(buyer, one, alternate, two);
    await assert.rejects(
      api.preflight(alternate.address, "pay", two.permit.orderId),
      /CHECK_SUBMITTED_TRANSACTION/,
    );

    await assert.rejects(api.quote(alternate.address, "pending", b.input), /REWARD_PENDING/);
    await act(buyer, "confirmPickup", one.permit.orderId);
    outage = true;
    await assert.rejects(api.quote(alternate.address, "offline", c.input), /ME_ID_UNAVAILABLE/);
    await assert.rejects(
      api.prepare(seller.address, "offline-funding", campaign),
      /ME_ID_UNAVAILABLE/,
    );
    await api.preflight(seller.address, "refund", one.permit.orderId);
    await act(seller, "refund", one.permit.orderId);
    const view = await api.order(buyer.address, one.permit.orderId);
    assert("credits" in view && view.status === "refunded");
    assert(view.credits[0]);
    await act(buyer, "withdraw", view.credits[0].allocationId);
    const share = await api.publish(buyer.address, "proof-first", one.permit.orderId);
    assert.equal((await api.proof(share.publicId)).mode, "meId");
    outage = false;
    // A second API process completes re-enrollment while the first is
    // waiting for the old identity response. The older result must lose.
    let winningCode: string | undefined;
    const delayed = createCheckout({
      ...setup,
      identity: identityPolicy(address, key, async (wallet) => {
        const previous = await resolve(wallet);
        if (wallet === ref.address) {
          identities.set(ref.address, "private-new-binding");
          winningCode = (await api.enroll(ref.address, "new-registration", a.id)).code;
        }
        return previous;
      }),
    });
    try {
      await assert.rejects(delayed.enroll(ref.address, "delayed", a.id), /ENROLLMENT_CHANGED/);
    } finally {
      delayed.close();
    }
    const changed = await api.enroll(ref.address, "new-registration", a.id);
    assert.equal(changed.code, winningCode);
    assert.notEqual(changed.code, a.input.code);
    await assert.rejects(api.enroll(ref.address, "link-first", a.id), /ENROLLMENT_CHANGED/);
    await assert.rejects(api.quote(buyer.address, "order-a", a.input), /LINK_UNKNOWN/);
    await assert.rejects(api.quote(buyer.address, "changed", b.input), /ENROLLMENT_CHANGED/);
    await assert.rejects(api.resolve(a.input.code), /LINK_UNKNOWN/);
    assert.equal((await api.order(buyer.address, one.permit.orderId)).status, "refunded");
    const fresh = await api.quote(alternate.address, "new-order", {
      code: changed.code,
      termsHash: a.input.termsHash,
    });
    await pay(alternate, fresh.transaction);
    await act(alternate, "confirmPickup", fresh.permit.orderId);
    await rpc.increaseTime({ seconds: 5 });
    await rpc.mine({ blocks: 1 });
    await act(buyer, "finalize", fresh.permit.orderId);
    identities.set(ref.address, "private-referrer");
    await assert.rejects(
      api.quote(buyer.address, "already-earned", b.input),
      /REWARD_ALREADY_EARNED/,
    );
    const latest = await api.quote(buyer.address, "other-merchant", c.input);
    api.close();
    api = open(generatePrivateKey());
    await assert.rejects(api.quote(buyer.address, "rotated", c.input), /IDENTITY_KEY_MISMATCH/);
    api.close();
    api = open();
    await assert.rejects(api.quote(buyer.address, "lost", c.input), /IDENTITY_KEY_UNAVAILABLE/);
    assert.equal((await api.order(alternate.address, fresh.permit.orderId)).status, "finalized");
    api.close();
    api = open(key);
    await assert.rejects(api.quote(buyer.address, "restart", b.input), /REWARD_ALREADY_EARNED/);
    assert(api.statement);
    const statement = await api.statement(seller.address);
    assert.equal(statement.metrics.finalized, 1);
    assert.equal(statement.metrics.refunded, 1);
    assert.equal(statement.campaigns.length, 1);
    assert.equal((await api.statement(branch.address)).orders.length, 0);
    const links = api.links(ref.address).items;
    assert.equal(links.length, 3);
    assert.equal(links.find((link) => link.campaignId === a.id)?.code, changed.code);
    assert(!JSON.stringify(links).includes(a.input.code));
    assert.deepEqual(
      api.attempts(buyer.address).items.map((i) => i.id),
      [latest.permit.orderId, one.permit.orderId],
    );
    // Closing stops sales, but does not strand reserved rewards or buyer funds.
    const late = account();
    identities.set(late.address, "private-late-buyer");
    await rpc.setBalance({ address: late.address, value: 10n ** 20n });
    const rival = account();
    identities.set(rival.address, "private-second-customer");
    await rpc.setBalance({ address: rival.address, value: 10n ** 20n });
    const single = await fund(seller, "one-slot", {
      ...campaign,
      slots: 1n,
      fundingAmount: campaign.reward,
    });
    const [winner, loser] = await Promise.all([
      api.quote(late.address, "last-slot-a", single.input),
      api.quote(rival.address, "last-slot-b", single.input),
    ]);
    assert.notEqual(winner.permit.buyerTag, loser.permit.buyerTag);
    await compete(late, winner, rival, loser);
    const exhausted = await api.funding(seller.address, single.id);
    assert.equal(exhausted.available, "0");
    assert.equal(exhausted.reserved, "2");
    const cancel = await api.preflight(late.address, "cancel", winner.permit.orderId);
    await pay(late, cancel.transaction);
    const restored = await api.funding(seller.address, single.id);
    assert.equal(restored.available, "2");
    assert.equal(restored.reserved, "0");
    const missed = await api.quote(late.address, "missed-order", c.input);
    await pay(buyer, latest.transaction);
    await pay(late, missed.transaction);
    const cancelledId = latest.permit.orderId;
    const expiredId = missed.permit.orderId;
    const exit = async (wallet: PrivateKeyAccount, operation: SettlementAction, id: Hex) => {
      const { transaction } = await recovered.preflight(wallet.address, operation, id);
      const { transactionHash: hash } = await pay(wallet, transaction);
      const { trackingId } = await recovered.track(wallet.address, hash, { operation, id, hash });
      const tracked = await recovered.tracked(wallet.address, trackingId);
      assert.equal(tracked.status, "confirmed");
      assert.equal(tracked.hash, hash);
    };
    const budget = async (free: string, held: string, recovered: string) => {
      const { available, reserved, reclaimed, closed } = await api.funding(other.address, c.id);
      assert(closed);
      assert.deepEqual([available, reserved, reclaimed], [free, held, recovered]);
    };
    outage = true;
    // A clean installation can derive exit rights from the verified ledger
    // without a tag key, identity lookup, or local checkout history.
    assert.equal(recovered.attempts(buyer.address).items.length, 0);
    assert(recovered.statement);
    const recoveredShop = await recovered.statement(other.address);
    assert.equal(recoveredShop.campaigns[0]?.activity, null);
    assert.deepEqual(
      recoveredShop.campaigns[0].actions.map((a) => a.method),
      ["close"],
    );
    assert(recoveredShop.orders.every((o) => o.actions.length === 0));
    const recoveredOrder = (await recovered.statement(buyer.address)).orders.find(
      (o) => o.orderId === cancelledId,
    );
    assert(recoveredOrder);
    assert.deepEqual(
      recoveredOrder.actions.map((a) => a.method),
      ["confirmPickup", "cancel"],
    );
    assert.deepEqual(
      recoveredOrder.actions[1]?.transaction,
      (await recovered.preflight(buyer.address, "cancel", cancelledId)).transaction,
    );
    assert.equal((await recovered.statement(branch.address)).orders.length, 0);
    await assert.rejects(recovered.order(buyer.address, cancelledId), /ORDER_UNKNOWN/);
    await assert.rejects(recovered.preflight(branch.address, "close", c.id), /CAMPAIGN_UNKNOWN/);
    await assert.rejects(
      recovered.preflight(branch.address, "cancel", cancelledId),
      /ORDER_UNKNOWN/,
    );
    await assert.rejects(recovered.preflight(other.address, "cancel", cancelledId), /BUYER_ONLY/);
    await assert.rejects(recovered.preflight(buyer.address, "refund", cancelledId), /SELLER_ONLY/);
    await assert.rejects(
      recovered.track(branch.address, "invalid-attempt", {
        operation: "cancel",
        id: cancelledId,
        hash: zeroHash,
      }),
      /ORDER_UNKNOWN/,
    );
    await exit(other, "close", c.id);
    await budget("6", "4", "0");
    await exit(other, "reclaimAvailable", c.id);
    await budget("0", "4", "6");
    await exit(buyer, "cancel", cancelledId);
    assert.equal((await api.order(buyer.address, cancelledId)).status, "cancelled");
    await budget("2", "2", "6");
    await exit(other, "reclaimAvailable", c.id);
    await budget("0", "2", "8");
    await assert.rejects(api.order(branch.address, expiredId), /ORDER_UNKNOWN/);
    await assert.rejects(api.preflight(branch.address, "expirePickup", expiredId), /CALL_REVERTED/);
    const pending = await api.order(late.address, expiredId);
    assert("payment" in pending);
    const deadline = BigInt(pending.payment.pickupBy);
    mock.timers.enable({ apis: ["Date"], now: Number(deadline) * 1000 });
    try {
      await rpc.setNextBlockTimestamp({ timestamp: deadline });
      await rpc.mine({ blocks: 1 });
      const due = await api.order(late.address, expiredId);
      assert.deepEqual(
        due.actions.map((a) => a.method),
        ["expirePickup"],
      );
      await assert.rejects(
        api.preflight(late.address, "confirmPickup", expiredId),
        /CALL_REVERTED/,
      );
      await assert.rejects(api.preflight(late.address, "cancel", expiredId), /CALL_REVERTED/);
      await exit(branch, "expirePickup", expiredId);
      await assert.rejects(api.order(branch.address, expiredId), /ORDER_UNKNOWN/);
      assert.equal((await api.order(late.address, expiredId)).status, "expired");
      await budget("2", "0", "8");
      await exit(other, "reclaimAvailable", c.id);
      await budget("0", "0", "10");
      await assert.rejects(api.preflight(other.address, "reclaimAvailable", c.id), /CALL_REVERTED/);
      const credits = async () =>
        (await setup.ledger()).credits.filter((credit) =>
          [c.id, cancelledId, expiredId].includes(credit.sourceId),
        );
      const issued = await credits();
      assert.deepEqual(
        issued.map(({ sourceId, kind, payee, amount }) => [sourceId, kind, payee, amount]),
        [
          [c.id, 3, other.address, 6n],
          [cancelledId, 0, buyer.address, 20n],
          [c.id, 3, other.address, 2n],
          [expiredId, 0, late.address, 20n],
          [c.id, 3, other.address, 2n],
        ],
      );
      for (const credit of issued) {
        const wallet = [buyer, late, other].find((w) => w.address === credit.payee);
        assert(wallet && !credit.withdrawn);
        await exit(wallet, "withdraw", credit.allocationId);
        await assert.rejects(
          api.preflight(wallet.address, "withdraw", credit.allocationId),
          /CREDIT_UNKNOWN/,
        );
      }
      const settled = await credits();
      assert.equal(settled.length, 5);
      assert(settled.every((credit) => credit.withdrawn));
    } finally {
      mock.timers.reset();
      outage = false;
    }
    const persisted = await readFile(path);
    for (const value of [...identities.values(), "private-new-binding", key, key.slice(2)])
      assert(!persisted.includes(value));
    process.stdout.write(
      JSON.stringify({
        network: "local-anvil",
        identity: "fixture",
        sharedMerchant: true,
        duplicateBlocked: true,
        sameBlockRaces: ["merchant-lock", "last-slot"],
        retryAfterRefund: true,
        independentMerchant: true,
        rawIdentityStored: false,
        staleEnrollmentBlocked: true,
        closedOfferReclaims: 3,
        offlineExits: true,
        recoveredFromLedger: true,
      }) + "\n",
    );
  } finally {
    recovered.close();
    api.close();
    await rm(dir, { recursive: true, force: true });
  }
});
