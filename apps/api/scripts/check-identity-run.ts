import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { evmUnitsPerUmec } from "@novera/protocol";
import { createTestClient, http, publicActions, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { withAnvil } from "../../../scripts/anvil.ts";
import { identityPolicy } from "../src/identity/policy.ts";
import { run } from "./me/funding.ts";
import { topUp } from "./me/identity-run.ts";
import { chainId } from "./me/network.ts";
import { manifest, verify } from "./me/proof.ts";
import { settle } from "./me/sale.ts";

// The live ME ID run on a disposable chain. Only the ME ID lookup is a fixture.
const wallet = () => privateKeyToAccount(generatePrivateKey());
await withAnvil(chainId, async (port) => {
  const dir = await mkdtemp(join(tmpdir(), "novera-id-run-"));
  try {
    const transport = http("http://127.0.0.1:" + String(port), { retryCount: 0 });
    const client = createTestClient({ transport, mode: "anvil", cacheTime: 0 }).extend(
      publicActions,
    );
    const payer = wallet(),
      owner = wallet(),
      buyer = wallet(),
      first = wallet(),
      second = wallet();
    const people = new Map<Address, string>([
      [owner.address, "private-shop"],
      [first.address, "private-ada"],
      [second.address, "private-tobi"],
      [buyer.address, "private-buyer"],
    ]);
    const price = 10n ** 11n;
    await client.setBalance({ address: payer.address, value: 10n ** 20n });
    const targets = [owner.address, first.address];
    assert.equal((await topUp(transport, payer, targets, price)).length, 2);
    assert.equal((await topUp(transport, payer, targets, price)).length, 0);
    await assert.rejects(topUp(transport, payer, [buyer.address], 1n), /GAS_LIMIT_EXCEEDED/);
    for (const w of [owner, buyer, second])
      await client.setBalance({ address: w.address, value: 10n ** 20n });
    const tag = generatePrivateKey();
    const setup = {
      owner,
      signer: wallet(),
      transport,
      maxGasPrice: price,
      path: join(dir, "checkout.sqlite"),
      statePath: join(dir, "run.sqlite"),
      identity: (contract: Address) =>
        identityPolicy(contract, tag, (address) => {
          const did = people.get(address);
          return Promise.resolve(did ? { status: "linked", did } : { status: "missing" });
        }),
    };
    const { manifest: funding } = await run(setup, true);
    assert(funding);
    assert.equal(funding.mode, "meId");
    assert.deepEqual((await run(setup, true)).manifest, funding);
    const wallets = { buyer, first, second };
    // A referrer without an ME ID cannot take part in this contract.
    people.delete(first.address);
    await assert.rejects(
      settle(setup, funding, wallets, () => {}),
      /ME_ID_MISSING/,
    );
    people.set(first.address, "private-ada");
    try {
      const sale = await settle(setup, funding, wallets, async (step) => {
        if (step !== "secondPickup") return;
        mock.timers.enable({ apis: ["Date"], now: Date.now() + 61_000 });
        await client.increaseTime({ seconds: 61 });
        await client.mine({ blocks: 1 });
      });
      assert.equal(sale.transactions.length, 11);
      const proof = manifest(funding, sale);
      await client.mine({ blocks: 1 });
      const result = await verify(proof, transport);
      assert.equal(result.verifiedTransactions, 14);
      assert.deepEqual(result.orders, ["refunded", "finalized"]);
      assert.equal(await client.getBalance({ address: proof.contract }), 18n * evmUnitsPerUmec);
      // The record must not pass as the other policy or name a person.
      await assert.rejects(verify({ ...proof, mode: "wallet" }, transport), /WRONG_BYTECODE/);
      for (const did of people.values()) assert(!JSON.stringify(proof).includes(did));
      process.stdout.write(
        JSON.stringify({ network: "local-anvil", mode: proof.mode, transactions: 14 }) + "\n",
      );
    } finally {
      mock.timers.reset();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
