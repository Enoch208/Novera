import assert from "node:assert/strict";

import { readFile } from "node:fs/promises";

import { campaignInput, checkoutAbi, eligibilityMode, metaEarthTestnetId } from "@novera/protocol";
import {
  createTestClient,
  defineChain,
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
    buyer = account(),
    alternate = account(),
    ref = account(),
    rival = account();
  assert.notEqual(buyer.address, alternate.address);
  const identities = new Map([
    [seller.address, "merchant"],
    [ref.address, "first"],
    [rival.address, "second"],
    [buyer.address, "one-customer"],
    [alternate.address, "one-customer"],
  ]);
  const resolve: ResolveIdentity = (address) => {
    const did = identities.get(address);
    return Promise.resolve(did ? { status: "linked", did } : { status: "missing" });
  };
  for (const w of [seller, buyer, alternate])
    await rpc.setBalance({ address: w.address, value: 10n ** 20n });
  const results = [];
  for (const mode of ["wallet", "meId"] as const) {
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
        args: [signer.address, eligibilityMode[mode]],
      }),
    );
    const address = deployed.contractAddress;
    assert(address);

    const code = await rpc.getCode({ address });
    assert(code);
    const api = createCheckout({
      transport,
      address,
      webOrigin: "https://shop.example",
      signer,
      path: ":memory:",
      read: settlementReader(transport, address, signer.address, eligibilityMode[mode], {
        codeHash: keccak256(code),
        checkpoint: (await rpc.getBlock({ blockNumber: 1n })).hash,
      }),
      ...(mode === "meId"
        ? { identity: identityPolicy(address, generatePrivateKey(), resolve) }
        : {}),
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
        functionName: "confirmPickup" | "refund" | "cancel" | "finalize",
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

      async function link(id: string, source: PrivateKeyAccount) {
        const { terms, transaction, permit } = await api.prepare(seller.address, "fund" + id, {
          ...campaign,
          item: id,
        });
        await pay(seller, transaction);
        const { code } = await api.enroll(source.address, "link" + id, terms.campaignId);
        return { code, termsHash: permit.termsHash };
      }
      const a = await link("A", ref),
        b = await link("B", rival);
      const x = await api.quote(buyer.address, "x", a),
        y = await api.quote(alternate.address, "y", b);
      assert.equal(x.permit.merchantScope, y.permit.merchantScope);
      const same = x.permit.buyerTag === y.permit.buyerTag;
      assert.equal(same, mode === "meId");
      const status = (tag: Hex) =>
        rpc.readContract({
          address,
          abi: checkoutAbi,
          functionName: "rewardStatus",
          args: [x.permit.merchantScope, tag],
        });
      await pay(buyer, x.transaction);
      const reserved = await status(x.permit.buyerTag);
      assert.equal(reserved, 1);
      const duplicate = await pay(alternate, y.transaction, !same);
      if (!same) await act(alternate, "cancel", y.permit.orderId);
      else {
        assert.equal(duplicate.logs.length, 0);
        await assert.rejects(api.quote(alternate.address, "pending", b), /REWARD_PENDING/);
      }
      await act(buyer, "confirmPickup", x.permit.orderId);
      await act(seller, "refund", x.permit.orderId);
      const released = await status(x.permit.buyerTag);
      assert.equal(released, 0);
      const z = await api.quote(alternate.address, "retry", b);
      await pay(alternate, z.transaction);
      await act(alternate, "confirmPickup", z.permit.orderId);
      await rpc.increaseTime({ seconds: 6 });
      await rpc.mine({ blocks: 1 });
      await act(seller, "finalize", z.permit.orderId);
      const final = await status(z.permit.buyerTag);
      assert.equal(final, 3);
      const left = await status(x.permit.buyerTag);
      if (same) await assert.rejects(api.quote(buyer.address, "after", a), /REWARD_ALREADY_EARNED/);
      else await api.quote(buyer.address, "after", a);
      assert.equal(left, same ? 3 : 0);
      results.push({
        mode,
        sameTag: same,
        first: reserved,
        secondPayment: duplicate.status,
        afterRefund: released,
        secondFinal: final,
        firstAfterSettlement: left,
      });
    } finally {
      api.close();
    }
  }
  const proof = {
    chain: "local-anvil",
    identity: "controlled fixture",
    signers: 2,
    offers: 2,
    results,
  };
  process.stdout.write(JSON.stringify(proof, null, 2) + "\n");
  assert.deepEqual(
    proof,
    JSON.parse(await readFile(new URL("./me/policy-check.json", import.meta.url), "utf8")),
  );
});
