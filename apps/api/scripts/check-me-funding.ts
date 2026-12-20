import { pilotInput, pilotReport } from "../src/ledger/pilot.ts";
import { verifySettlementCall } from "../src/ledger/calls.ts";
import { report } from "./me/export.ts";
import { accountStatement } from "../src/ledger/account.ts";
import { reconcile } from "../src/ledger/sync.ts";
import { uniqueLogs } from "../src/ledger/project.ts";
import { manifest as buildProof, verify } from "./me/proof.ts";
import { mock } from "node:test";
import { settle } from "./me/sale.ts";
import { evmUnitsPerUmec } from "@novera/protocol";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestClient, http, publicActions, toHex, zeroHash } from "viem";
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
    const url = "http://127.0.0.1:" + String(port);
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
        if (
          typeof init?.body === "string" &&
          init.body.includes("eth_sendRawTransaction") &&
          ++sent === 2
        )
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
    assert(manifest.offers[0] && manifest.offers[1]);
    assert.notEqual(manifest.offers[0].campaignId, manifest.offers[1].campaignId);
    assert.equal(await client.getBalance({ address: manifest.contract }), 20n * evmUnitsPerUmec);
    const retry = await run(setup, true);
    assert.deepEqual(retry.manifest, manifest);
    assert.equal(await client.getTransactionCount({ address: owner.address }), 3);
    await assert.rejects(run({ ...setup, signer: wallet() }, true), /SIGNER_CHANGED/);
    let omitFunding = true;
    const fundingTransport = http(url, {
      retryCount: 0,
      fetchFn: (input, init) => {
        if (omitFunding && typeof init?.body === "string") {
          const request = JSON.parse(init.body) as { method: string; id: number };
          if (request.method === "eth_getLogs")
            return Promise.resolve(Response.json({ jsonrpc: "2.0", id: request.id, result: [] }));
        }
        return fetch(input, init);
      },
    });
    const api = createCheckout({
      transport: fundingTransport,
      address: manifest.contract,
      signer,
      path: setup.path,
      webOrigin: "https://shop.example",
      read: settlementReader(transport, manifest.contract, signer.address),
    });
    try {
      const [first] = manifest.offers;
      assert(first);
      await assert.rejects(
        api.enroll(wallet().address, "missing-funding", first.campaignId),
        /FUNDING_UNVERIFIED/,
      );
      omitFunding = false;
      for (const offer of manifest.offers) {
        const link = await api.enroll(
          wallet().address,
          "enroll-" + offer.campaignId,
          offer.campaignId,
        );
        const preview = await api.resolve(link.code);
        assert.equal(preview.fundingReceipt?.transaction, offer.hash);
        assert.equal(preview.remainingSlots, "5");
        assert.equal(preview.termsHash, offer.termsHash);
        assert.equal(preview.holdSeconds, 60);
        assert.equal(preview.available, true);
      }
    } finally {
      api.close();
    }
    const config = { transport, pin: manifest, path: join(dir, "ledger.sqlite"), confirmations: 1 };
    const initial = await reconcile(config, "rebuild");
    assert.equal(initial.events, 2);
    assert.equal(accountStatement(initial, owner.address).metrics.rewardCostPerKeptOrder, null);
    const snapshot = await client.snapshot();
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
      const ledger = await reconcile(config);
      assert.equal(ledger.events, 14);
      assert.equal(ledger.credits.length, 3);
      assert.equal(ledger.surplus, 0n);
      assert.deepEqual(await reconcile(config, "compare"), ledger);
      assert.deepEqual(await reconcile(config), ledger);
      const seller = accountStatement(ledger, owner.address);
      assert.equal(seller.metrics.finalized, 1);
      assert.equal(seller.metrics.refunded, 1);
      assert.equal(seller.metrics.rewardSpend, String(2n * evmUnitsPerUmec));
      assert.equal(seller.metrics.retainedSales, String(20n * evmUnitsPerUmec));
      assert.equal(
        accountStatement(ledger, wallets.first.address).orders[0]?.rewardStatus,
        "released",
      );
      assert.equal(
        accountStatement(ledger, wallets.second.address).orders[0]?.rewardStatus,
        "withdrawn",
      );
      assert.equal(accountStatement(ledger, wallet().address).orders.length, 0);
      const visitor = {
        date: "2026-12-20",
        role: "buyer",
        group: "team",
        device: "desktop",
        assisted: true,
        consentToQuote: false,
        opened: true,
      };
      function observe(attempts: unknown[], overrides: Record<string, unknown> = {}) {
        const input = pilotInput.parse({
          campaignIds: manifest?.offers.map((o) => o.campaignId),
          invited: { team: 1, independent: 1 },
          participants: [{ ...visitor, ...overrides, attempts }],
        });
        return pilotReport(input, ledger, [sale.kept, sale.returned], () => false);
      }
      const kept = { orderId: sale.kept };
      const pilot = observe([
        { orderId: sale.returned },
        kept,
        { failureReason: "Repeat attempt refused" },
      ]);
      const [team, independent] = pilot.groups;
      assert(team && independent);
      assert.equal(team.attempts, 3);
      assert.equal(team.noConfirmedPayment, 1);
      assert.equal(team.opened, 1);
      assert.equal(team.confirmed.paid, 2);
      assert.equal(team.confirmed.refunded, 1);
      assert.equal(team.confirmed.finalized, 1);
      assert.equal(
        team.confirmed.buyerWithdrawals +
          team.confirmed.rewardWithdrawals +
          team.confirmed.sellerWithdrawals,
        3,
      );
      assert.equal(independent.participants, 0);
      assert.equal(independent.opened, null);
      assert(!JSON.stringify(pilot).includes(sale.kept));
      assert.throws(() => observe([kept], { group: "independent" }), /Internal rehearsal/);
      assert.throws(() => observe([kept, kept]), /Duplicate/);
      assert.throws(() => observe([{ orderId: zeroHash }]), /unconfirmed/);
      assert.throws(() => observe([kept], { approvedQuote: "Not approved" }), /consent/);
      assert.throws(() => observe([{ ...kept, sharedProofId: "x".repeat(32) }]), /public receipt/);
      const logs = await client.getLogs({
        address: manifest.contract,
        fromBlock: 1n,
        toBlock: "latest",
      });
      assert.equal(uniqueLogs(manifest.contract, [...logs, ...logs]).length, logs.length);
      const [firstLog] = logs;
      assert(firstLog);
      assert.throws(
        () => uniqueLogs(manifest.contract, [...logs, { ...firstLog, data: "0x11" }]),
        /LEDGER_MISMATCH/,
      );
      const hash = firstLog.transactionHash;
      assert(hash);
      const tx = await client.getTransaction({ hash });
      const receipt = await client.getTransactionReceipt({ hash });
      const fundedLogs = uniqueLogs(manifest.contract, receipt.logs);
      verifySettlementCall(manifest.contract, tx, receipt, fundedLogs);
      for (const patch of [
        { value: tx.value + 1n },
        { input: zeroHash },
        { from: wallet().address },
        { to: wallet().address },
        { chainId: 1 },
      ]) {
        assert.throws(() => {
          verifySettlementCall(manifest.contract, { ...tx, ...patch }, receipt, fundedLogs);
        }, /LEDGER_MISMATCH/);
      }
      assert.throws(() => {
        verifySettlementCall(
          manifest.contract,
          tx,
          receipt,
          fundedLogs.map((log) => ({ ...log, address: wallet().address })),
        );
      }, /LEDGER_MISMATCH/);
      const proof = buildProof(manifest, sale);
      await assert.rejects(verify(proof, transport), /AWAITING_CONFIRMATIONS/);
      await client.mine({ blocks: 1 });
      const result = await verify(proof, transport);
      assert.deepEqual(result.availableUmec, ["10", "8"]);
      assert.equal(result.historicalState, "archive");
      const pickup = proof.transactions.find((t) => t.step === "firstPickup");
      assert(pickup);
      const pickupBlock = toHex(BigInt(pickup.block)),
        pickupHash = pickup.hash;
      type RpcData = {
        input: string;
        from: string;
        transactionIndex: string;
        transactions: string[];
        logs: { address: string }[];
      };
      function inconsistent(method: string, change: (data: RpcData) => void) {
        return http(url, {
          retryCount: 0,
          fetchFn: async (input, init) => {
            const response = await fetch(input, init);
            assert(typeof init?.body === "string");
            const req = JSON.parse(init.body) as { method: string; params: unknown[] };
            if (
              req.method !== method ||
              req.params[0] !== (method === "eth_getBlockByNumber" ? pickupBlock : pickupHash)
            )
              return response;
            const body = (await response.json()) as { result: RpcData };
            change(body.result);
            return Response.json(body);
          },
        });
      }
      const receiptMethod = "eth_getTransactionReceipt";
      for (const [method, change, reason] of [
        [
          "eth_getTransactionByHash",
          (r) => {
            r.input = r.input.slice(0, 10) + zeroHash.slice(2);
          },
          /LEDGER_MISMATCH/,
        ],
        [
          "eth_getBlockByNumber",
          (r) => {
            r.transactions = [];
          },
          /WRONG_TRANSACTION/,
        ],
        [
          receiptMethod,
          (r) => {
            r.from = owner.address;
          },
          /WRONG_TRANSACTION/,
        ],
        [
          receiptMethod,
          (r) => {
            r.transactionIndex = "0x4";
          },
          /WRONG_TRANSACTION/,
        ],
        [
          receiptMethod,
          (r) => {
            r.logs.push(...r.logs);
          },
          /WRONG_EVENT_SEQUENCE/,
        ],
        [
          receiptMethod,
          (r) => {
            assert(r.logs[0]);
            r.logs[0].address = owner.address;
          },
          /WRONG_EVENT_SEQUENCE/,
        ],
      ] satisfies [string, (r: RpcData) => void, RegExp][]) {
        await assert.rejects(verify(proof, inconsistent(method, change)), reason);
      }
      const { html, csv } = report(result, "local");
      assert(html.includes("HISTORICAL RECORD") && !html.includes("<script"));
      assert(csv.includes("internal,") && csv.includes(",2,2,1,1,3,20,2,"));
      for (const value of [
        sale.buyer,
        sale.first,
        sale.second,
        owner.address,
        manifest.signer,
        sale.returned,
        sale.kept,
      ]) {
        assert(!html.includes(value) && !csv.includes(value));
      }
      // Later unsolicited funds must never change the historical report.
      await client.setBalance({ address: manifest.contract, value: 19n * evmUnitsPerUmec });
      await client.mine({ blocks: 1 });
      function archiveProxy(failure: "pruned" | "timeout" | "wrong") {
        return http(url, {
          retryCount: 0,
          fetchFn: async (input, init) => {
            assert(typeof init?.body === "string");
            const request = JSON.parse(init.body) as {
              method: string;
              id: number;
              params?: unknown[];
            };
            if (
              request.method === "eth_getBalance" &&
              request.params?.[1] === toHex(BigInt(result.endBlock))
            ) {
              const reply =
                failure === "wrong"
                  ? { result: "0x0" }
                  : {
                      error: {
                        code: -32000,
                        message: failure === "pruned" ? "missing trie node" : "provider timeout",
                      },
                    };
              return Response.json({ jsonrpc: "2.0", id: request.id, ...reply });
            }
            return fetch(input, init);
          },
        });
      }
      const rebuilt = await verify(proof, archiveProxy("pruned"));
      assert.equal(rebuilt.historicalState, "reconstructed");
      assert.equal(rebuilt.gasDebits, null);
      assert.equal(rebuilt.heldUmec, "18");
      assert.equal(rebuilt.currentBalanceEvm, String(19n * evmUnitsPerUmec));
      assert.deepEqual(rebuilt.receipts, result.receipts);
      const fallback = report(rebuilt, "local");
      assert(fallback.csv.includes(",,reconstructed"));
      assert(fallback.html.includes("Reconstructed from confirmed logs"));
      assert(fallback.html.includes("Historical wallet fees are unavailable"));
      await assert.rejects(verify(proof, archiveProxy("timeout")), /provider timeout/);
      await assert.rejects(verify(proof, archiveProxy("wrong")), /WRONG_BALANCE/);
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
    await client.revert({ id: snapshot });
    await client.mine({ blocks: 18 });
    await assert.rejects(reconcile(config, "compare"), /LEDGER_MISMATCH/);
    const repaired = await reconcile(config);
    assert.equal(repaired.events, 2);
    assert.equal(repaired.balance, initial.balance);
    assert.deepEqual(repaired.campaigns, initial.campaigns);
    assert.equal(repaired.receipts.length, 0);
    assert.deepEqual(await reconcile(config, "compare"), repaired);
    process.stdout.write(
      JSON.stringify({
        reorgRecovered: true,
        network: "local-anvil",
        deployment: 1,
        offers: 2,
        totalDepositUmec: "20",
        lostResponseRecovered: true,
        duplicateFunding: 0,
      }) + "\n",
    );
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});
