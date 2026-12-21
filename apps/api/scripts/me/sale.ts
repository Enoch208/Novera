import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { checkoutAbi, eligibilityMode, evmUnitsPerUmec, settlementEvents } from "@novera/protocol";
import {
  encodeFunctionData,
  isAddressEqual,
  parseEventLogs,
  type Hex,
  type TransactionReceipt,
} from "viem";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { settlementReader } from "../../src/checkout/chain.ts";
import { createCheckout } from "../../src/checkout/service.ts";
import { CheckoutError } from "../../src/checkout/store.ts";
import { check, connect, head } from "./network.ts";
import { journal, submit } from "./submit.ts";
import type { Setup, run } from "./funding.ts";

type Funding = NonNullable<Awaited<ReturnType<typeof run>>["manifest"]>;
type Accounts = { buyer: PrivateKeyAccount; first: PrivateKeyAccount; second: PrivateKeyAccount };
type Quote = Awaited<ReturnType<ReturnType<typeof createCheckout>["quote"]>>;
const unit = evmUnitsPerUmec;

export async function settle(
  setup: Setup,
  funding: Funding,
  wallets: Accounts,
  progress: (step: string, hash: Hex) => void | Promise<void>,
) {
  const { owner, signer, path, statePath, transport, checkpoint, maxGasPrice } = setup;
  const { buyer, first, second } = wallets;
  const { contract: address, offers } = funding;
  const [a, b] = offers;
  check(
    a &&
      b &&
      a.campaignId !== b.campaignId &&
      owner.address === funding.owner &&
      signer.address === funding.signer,
    "INVALID_FUNDING",
  );
  check(
    new Set([owner, signer, buyer, first, second].map((w) => w.address)).size === 5,
    "DISTINCT_WALLETS_REQUIRED",
  );
  const client = connect(transport);
  await head(client, checkpoint);
  const identity = setup.identity?.(address);
  const read = settlementReader(
    transport,
    address,
    signer.address,
    identity ? eligibilityMode.meId : eligibilityMode.wallet,
  );
  const api = createCheckout({
    address,
    path,
    signer,
    webOrigin: "https://localhost:3000",
    transport,
    read,
    ...(identity ? { identity } : {}),
  });
  const book = journal(statePath, owner, signer.address);
  const purchases = journal(statePath, buyer, signer.address);
  const payouts = journal(statePath, second, signer.address);
  const transactions: { step: string; hash: Hex; block: string }[] = [];
  try {
    check(
      book.find(0)?.hash === funding.deployment &&
        book.find(1)?.hash === a.hash &&
        book.find(2)?.hash === b.hash,
      "UNKNOWN_DEPLOYMENT",
    );
    const linkA = await api.enroll(first.address, "ref-" + a.campaignId, a.campaignId);
    const linkB = await api.enroll(second.address, "ref-" + b.campaignId, b.campaignId);
    const inputA = { code: linkA.code, termsHash: a.termsHash };
    const inputB = { code: linkB.code, termsHash: b.termsHash };
    const send = async (
      step: string,
      w: PrivateKeyAccount,
      nonce: number,
      data: Hex,
      value = 0n,
      to = address,
      proposal = "",
    ) => {
      const log = w === owner ? book : w === buyer ? purchases : payouts;
      const r = await submit(
        client,
        w,
        log,
        nonce,
        { data, value, to },
        maxGasPrice,
        checkpoint,
        proposal,
      );
      transactions.push({ step, hash: r.transactionHash, block: String(r.blockNumber) });
      await progress(step, r.transactionHash);
      return r;
    };
    const pay = async (
      step: string,
      index: number,
      input: typeof inputA,
      ref: PrivateKeyAccount,
    ) => {
      const saved = purchases.find(index);
      const q: Quote = saved
        ? (JSON.parse(saved.proposal) as Quote)
        : await api.quote(buyer.address, randomUUID(), input);
      check(
        q.transaction.to === address &&
          BigInt(q.transaction.value) === 20n * unit &&
          q.permit.referrer === ref.address &&
          q.permit.termsHash === input.termsHash &&
          BigInt(q.permit.reward) === 2n * unit,
        "WRONG_ORDER",
      );
      await send(step, buyer, index, q.transaction.data, 20n * unit, address, JSON.stringify(q));
      return q.permit.orderId;
    };
    const call = (functionName: "confirmPickup" | "withdraw" | "refund" | "finalize", id: Hex) =>
      encodeFunctionData({ abi: checkoutAbi, functionName, args: [id] });
    const allocation = (
      receipt: TransactionReceipt,
      sourceId: Hex,
      payee: PrivateKeyAccount,
      kind: number,
      amount: bigint,
    ) => {
      const logs = receipt.logs.filter((l) => isAddressEqual(l.address, address) && !l.removed);
      const credit = parseEventLogs({
        abi: settlementEvents,
        eventName: "CreditIssued",
        logs,
      }).find((e) => e.args.kind === kind);
      check(
        credit &&
          credit.args.sourceId === sourceId &&
          credit.args.payee === payee.address &&
          credit.args.amount === amount * unit,
        "INVALID_CREDIT",
      );
      return credit.args.allocationId;
    };
    const refused = async (input: typeof inputA, reason: string, wallet = buyer.address) => {
      try {
        await api.quote(wallet, randomUUID(), input);
      } catch (error) {
        if (error instanceof CheckoutError && error.message === reason) return;
        throw error;
      }
      check(false, "ELIGIBILITY_NOT_ENFORCED");
    };
    // A new wallet has no ME ID, so this contract must not quote it.
    if (identity)
      await refused(inputA, "ME_ID_MISSING", privateKeyToAccount(generatePrivateKey()).address);
    // Only these dedicated test accounts receive gas and purchase funds.
    await send("buyerFloat", owner, 3, "0x", 35n * unit, buyer.address);
    await send("referrerGas", owner, 4, "0x", 3n * unit, second.address);
    const returned = await pay("firstPayment", 0, inputA, first);
    if (!book.find(5)) await refused(inputB, "REWARD_PENDING");
    await send("firstPickup", buyer, 1, call("confirmPickup", returned));
    const refund = await send("refund", owner, 5, call("refund", returned));
    await send(
      "refundWithdrawal",
      buyer,
      2,
      call("withdraw", allocation(refund, returned, buyer, 0, 20n)),
    );
    const kept = await pay("secondPayment", 3, inputB, second);
    await send("secondPickup", buyer, 4, call("confirmPickup", kept));
    const [purchase] = await client.readContract({
      abi: checkoutAbi,
      address,
      functionName: "order",
      args: [kept],
    });
    check(purchase.unlockAt > 0n, "PICKUP_NOT_CONFIRMED");
    for (
      let attempt = 0;
      (await head(client, checkpoint)).timestamp < purchase.unlockAt;
      attempt++
    ) {
      check(attempt < 24, "WAIT_FOR_RETURN_WINDOW");
      await wait(4_000);
    }
    const sale = await send("finalize", buyer, 5, call("finalize", kept));
    await refused(inputA, "REWARD_ALREADY_EARNED");
    await send("saleWithdrawal", owner, 6, call("withdraw", allocation(sale, kept, owner, 1, 20n)));
    await send(
      "rewardWithdrawal",
      second,
      0,
      call("withdraw", allocation(sale, kept, second, 2, 2n)),
    );
    return {
      returned,
      kept,
      buyer: buyer.address,
      first: first.address,
      second: second.address,
      transactions,
    };
  } finally {
    api.close();
    book.close();
    purchases.close();
    payouts.close();
  }
}
