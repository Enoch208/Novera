import { manifest as buildProof, verify } from "./me/proof.ts";
import { mock } from "node:test";
import { settle } from "./me/sale.ts";
import { evmUnitsPerUmec } from "@novera/protocol";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestClient, http, publicActions, zeroHash } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { withAnvil } from "../../../scripts/anvil.ts";
import { run } from "./me/funding.ts";
import { chainId } from "./me/network.ts";
import { settlementReader } from "../src/checkout/chain.ts";
import { createCheckout } from "../src/checkout/service.ts";

const wallet = () => privateKeyToAccount(generatePrivateKey());
await withAnvil(chainId, async (port) => {
  const dir = await mkdtemp(join(tmpdir(), "novera-me-"));
  try {
    const owner = wallet(),
      signer = wallet();
    const url = "http://127.0.0.1:" + port;
    const transport = http(url, { retryCount: 0 });
    const client = createTestClient({ transport, mode: "anvil", cacheTime: 0 }).extend(
      publicActions,
    );
    const setup = {
      owner,
      signer,
      transport,
      maxGasPrice: 10n ** 11n,
      path: join(dir, "checkout.sqlite"),
      statePath: join(dir, "me.sqlite"),
    };
    const status = await run(setup, false);
    assert.equal(status.status.sufficient, false);
    await assert.rejects(run(setup, true), /INSUFFICIENT_TEST_FUNDS/);
    assert.equal(await client.getBlockNumber(), 0n);
    const wallets = { buyer: wallet(), first: wallet(), second: wallet() };
    for (const w of [wallets.buyer, wallets.second])
      await client.setBalance({ address: w.address, value: 10n ** 20n });
    await client.setBalance({ address: owner.address, value: 10n ** 20n });
    await assert.rejects(run({ ...setup, maxGasPrice: 1n }, true), /GAS_LIMIT_EXCEEDED/);
    await assert.rejects(run({ ...setup, signer: owner }, true), /SIGNER_MUST_BE_SEPARATE/);
    let sent = 0;
    const flaky = http(url, {
      retryCount: 0,
      fetchFn: async (input, init) => {
        const response = await fetch(input, init);
        if (String(init?.body).includes("eth_sendRawTransaction") && ++sent === 2)
          throw new Error("Lost response");
        return response;
      },
    });
    await assert.rejects(run({ ...setup, transport: flaky }, true), /Lost response/);
    assert.equal(await client.getTransactionCount({ address: owner.address }), 2);
    await assert.rejects(run({ ...setup, checkpoint: zeroHash }, true), /WRONG_NETWORK/);
    const { manifest } = await run(setup, true);
    assert(manifest);
    assert.equal(manifest.offers.length, 2);
    assert.notEqual(manifest.offers[0]!.campaignId, manifest.offers[1]!.campaignId);
    assert.equal(await client.getBalance({ address: manifest.contract }), 20n * evmUnitsPerUmec);
    const retry = await run(setup, true);
    assert.deepEqual(retry.manifest, manifest);
    assert.equal(await client.getTransactionCount({ address: owner.address }), 3);
    await assert.rejects(run({ ...setup, signer: wallet() }, true), /SIGNER_CHANGED/);
    const api = createCheckout({
      address: manifest.contract,
      signer,
      path: setup.path,
      webOrigin: "https://shop.example",
      read: settlementReader(transport, manifest.contract, signer.address),
    });
    try {
      for (const offer of manifest.offers) {
        const link = await api.enroll(
          wallet().address,
          "enroll-" + offer.campaignId,
          offer.campaignId,
        );
        const preview = await api.resolve(link.code);
        assert.equal(preview.remainingSlots, "5");
        assert.equal(preview.termsHash, offer.termsHash);
        assert.equal(preview.holdSeconds, 60);
        assert.equal(preview.available, true);
      }
    } finally {
      api.close();
    }
    const advance = async (step: string) => {
      if (step !== "secondPickup") return;
      const now = Date.now();
      mock.timers.enable({ apis: ["Date"], now: now + 61_000 });
      await client.increaseTime({ seconds: 61 });
      await client.mine({ blocks: 1 });
    };
    try {
      const sale = await settle(setup, manifest, wallets, advance);
      assert.equal(sale.transactions.length, 11);
      assert.equal(await client.getBalance({ address: manifest.contract }), 18n * evmUnitsPerUmec);
      const replay = await settle(setup, manifest, wallets, () => {});
      assert.deepEqual(replay, sale);
      const proof = buildProof(manifest, sale);
      const result = await verify(proof, transport);
      assert.deepEqual(result.availableUmec, ["10", "8"]);
      await assert.rejects(verify({ ...proof, chainId: 1 }, transport), /INVALID_RUN/);
      await assert.rejects(
        verify({ ...proof, expected: { ...proof.expected, price: "19" } }, transport),
        /WRONG_TOTALS/,
      );
      await assert.rejects(
        verify(
          { ...proof, transactions: proof.transactions.filter((t) => t.step !== "refund") },
          transport,
        ),
        /INCOMPLETE_TRANSACTIONS/,
      );
      await assert.rejects(
        verify({ ...proof, second: wallet().address }, transport),
        /WRONG_RECIPIENT/,
      );
      await assert.rejects(
        verify({ ...proof, contract: wallet().address }, transport),
        /WRONG_DEPLOYMENT/,
      );
    } finally {
      mock.timers.reset();
    }
    console.log(
      JSON.stringify({
        network: "local-anvil",
        deployment: 1,
        offers: 2,
        totalDepositUmec: "20",
        lostResponseRecovered: true,
        duplicateFunding: 0,
      }),
    );
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});
