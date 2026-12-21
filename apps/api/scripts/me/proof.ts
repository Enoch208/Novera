import { readFileSync } from "node:fs";
import { verifySettlementCall } from "../../src/ledger/calls.ts";
import { project, uniqueLogs } from "../../src/ledger/project.ts";
import { reconcile, hubConfirmations } from "../../src/ledger/sync.ts";
import {
  checkoutAbi,
  eligibilityMode,
  evmUnitsPerUmec as unit,
  hashCampaignTerms,
  orderReceipt,
  publicReceiptV1,
  settlementEvents,
  walletMerchantScope,
} from "@novera/protocol";
import {
  BaseError,
  decodeFunctionData,
  getContractAddress,
  isAddressEqual,
  keccak256,
  parseAbi,
  parseEventLogs,
  stringToHex,
  type Address,
  type Hex,
  type Log,
  type Transport,
} from "viem";
import { chainId, check, connect, creation, head } from "./network.ts";
import type { run } from "./funding.ts";
import type { settle } from "./sale.ts";

type Funding = NonNullable<Awaited<ReturnType<typeof run>>["manifest"]>;
type Sale = Awaited<ReturnType<typeof settle>>;
export const abiHash = keccak256(
  stringToHex(JSON.stringify([...checkoutAbi, ...settlementEvents])),
);
const liabilities = parseAbi([
  "function paymentEscrow() view returns (uint256)",
  "function rewardLiability() view returns (uint256)",
  "function creditLiability() view returns (uint256)",
]);

export function manifest(funding: Funding, sale: Sale) {
  const [a, b] = funding.offers;
  check(a && b, "INCOMPLETE_FUNDING");
  const {
    owner,
    signer,
    contract,
    codeHash,
    deployment,
    mode,
    unit: denom,
    depositPerOffer,
    endsAt,
  } = funding;
  const { returned, kept, buyer, first, second } = sale;
  return {
    schemaVersion: 1,
    network: "Meta Earth Hub testnet",
    chainId,
    mode,
    unit: denom,
    evmUnitsPerUmec: String(unit),
    abiHash,
    creationHash: funding.creationHash,
    runId: kept,
    contract,
    codeHash,
    owner,
    signer,
    buyer,
    first,
    second,
    endsAt,
    expected: {
      price: "20",
      reward: "2",
      depositPerOffer,
      available: ["10", "8"],
      withdrawals: ["20", "20", "2"],
      balance: "18",
    },
    campaigns: [a, b].map(({ campaignId, termsHash }) => ({ campaignId, termsHash })),
    orders: [returned, kept],
    transactions: [
      { step: "deploy", hash: deployment, block: funding.deploymentBlock },
      { step: "fundA", hash: a.hash, block: a.block },
      { step: "fundB", hash: b.hash, block: b.block },
      ...sale.transactions,
    ],
  };
}
export type Proof = ReturnType<typeof manifest>;

export function recordedProof() {
  return JSON.parse(readFileSync(new URL("./testnet.json", import.meta.url), "utf8")) as Proof;
}

export async function verify(
  proof: Proof,
  transport: Transport,
  checkpoint?: Hex,
  compiled = true,
) {
  const {
    contract: address,
    owner,
    signer,
    buyer,
    first,
    second,
    transactions,
    expected,
    campaigns,
    orders,
  } = proof;
  const [a, b] = campaigns;
  const [returned, kept] = orders;
  check(
    proof.chainId === chainId &&
      proof.schemaVersion === 1 &&
      proof.network === "Meta Earth Hub testnet" &&
      (proof.mode === "wallet" || proof.mode === "meId") &&
      proof.abiHash === abiHash &&
      proof.unit === "umec" &&
      proof.evmUnitsPerUmec === String(unit) &&
      campaigns.length === 2 &&
      a &&
      b &&
      a.campaignId !== b.campaignId &&
      returned &&
      kept &&
      returned !== kept &&
      proof.runId === kept &&
      orders.length === 2,
    "INVALID_RUN",
  );

  check(
    expected.depositPerOffer === String(10n * unit) &&
      expected.price === "20" &&
      expected.reward === "2" &&
      expected.available.join(",") === "10,8" &&
      expected.withdrawals.join(",") === "20,20,2" &&
      expected.balance === "18",
    "WRONG_TOTALS",
  );
  check(address === getContractAddress({ from: owner, nonce: 0n }), "WRONG_DEPLOYMENT");
  const policy = eligibilityMode[proof.mode];
  const client = connect(transport);
  const tip = await head(client, checkpoint);
  if (compiled)
    check(keccak256(await creation(signer, policy)) === proof.creationHash, "WRONG_BYTECODE");
  const sequence: [string, Address, string, bigint, Address?][] = [
    ["deploy", owner, "deploy", 0n],
    ["fundA", owner, "createCampaign", 10n],
    ["fundB", owner, "createCampaign", 10n],
    ["buyerFloat", owner, "transfer", 35n, buyer],
    ["referrerGas", owner, "transfer", 3n, second],
    ["firstPayment", buyer, "pay", 20n],
    ["firstPickup", buyer, "confirmPickup", 0n],
    ["refund", owner, "refund", 0n],
    ["refundWithdrawal", buyer, "withdraw", 0n],
    ["secondPayment", buyer, "pay", 20n],
    ["secondPickup", buyer, "confirmPickup", 0n],
    ["finalize", buyer, "finalize", 0n],
    ["saleWithdrawal", owner, "withdraw", 0n],
    ["rewardWithdrawal", second, "withdraw", 0n],
  ];
  check(
    transactions.length === sequence.length &&
      new Set(transactions.map((t) => t.hash)).size === sequence.length,
    "INCOMPLETE_TRANSACTIONS",
  );
  const logs: Log[] = [];
  let previous = -1n;
  let index = -1;
  const blocks = new Map<bigint, bigint>();
  for (let start = 0; start < transactions.length; start += 4) {
    const batch = await Promise.all(
      transactions.slice(start, start + 4).map(async ({ hash, block, step }, i) => {
        const entry = sequence[start + i];
        check(entry, "WRONG_SEQUENCE");
        const [name, wallet, method, amount, to = address] = entry;
        check(name === step, "WRONG_SEQUENCE");
        const blockNumber = BigInt(block);
        const [receipt, tx, canonical] = await Promise.all([
          client.getTransactionReceipt({ hash }),
          client.getTransaction({ hash }),
          client.getBlock({ blockNumber }),
        ]);
        check(
          tx.hash === hash &&
            tx.chainId === chainId &&
            isAddressEqual(tx.from, wallet) &&
            tx.value === amount * unit &&
            receipt.status === "success" &&
            receipt.transactionHash === hash &&
            isAddressEqual(receipt.from, wallet) &&
            tx.transactionIndex === receipt.transactionIndex &&
            canonical.number === blockNumber &&
            canonical.transactions[receipt.transactionIndex] === hash &&
            tx.blockHash === canonical.hash &&
            receipt.blockHash === canonical.hash &&
            receipt.blockNumber === blockNumber &&
            tx.blockNumber === blockNumber,
          "WRONG_TRANSACTION",
        );
        if (method === "deploy") {
          check(
            !tx.to &&
              receipt.to === null &&
              receipt.logs.length === 0 &&
              receipt.contractAddress &&
              isAddressEqual(receipt.contractAddress, address) &&
              keccak256(tx.input) === proof.creationHash,
            "WRONG_DEPLOYMENT",
          );
        } else {
          check(
            tx.to && receipt.to && isAddressEqual(receipt.to, to) && isAddressEqual(tx.to, to),
            "WRONG_RECIPIENT",
          );
          if (method === "transfer")
            check(tx.input === "0x" && receipt.logs.length === 0, "WRONG_TRANSFER");
          else {
            // A method selector alone does not bind a pickup or withdrawal
            // to its order. Check the exact call against its own receipt.
            const mined = uniqueLogs(address, receipt.logs);
            check(
              mined.length === receipt.logs.length &&
                mined.every((log, i) => log.logIndex === receipt.logs[i]?.logIndex),
              "WRONG_EVENT_SEQUENCE",
            );
            verifySettlementCall(address, tx, receipt, mined);
            const call = decodeFunctionData({ abi: checkoutAbi, data: tx.input });
            check(call.functionName === method, "WRONG_METHOD");
            if (call.functionName === "createCampaign") {
              const [terms, permit] = call.args;
              const campaign = step === "fundA" ? a : b;
              check(
                terms.campaignId === campaign.campaignId &&
                  hashCampaignTerms(terms) === campaign.termsHash &&
                  (terms.merchantScope === walletMerchantScope(owner)) === (policy === 0) &&
                  terms.owner === owner &&
                  terms.mode === policy &&
                  terms.endsAt === BigInt(proof.endsAt) &&
                  terms.price === 20n * unit &&
                  terms.reward === 2n * unit &&
                  terms.holdSeconds === 60 &&
                  terms.pickupSeconds === 900 &&
                  permit.fundingAmount === amount * unit,
                "WRONG_TERMS",
              );
            }
          }
        }
        return { receipt, time: canonical.timestamp };
      }),
    );
    for (const { receipt, time } of batch) {
      const { blockNumber, transactionIndex, transactionHash, blockHash } = receipt;
      check(
        blockNumber > previous || (blockNumber === previous && transactionIndex > index),
        "WRONG_SEQUENCE",
      );
      previous = blockNumber;
      index = transactionIndex;
      blocks.set(blockNumber, time);
      for (const log of receipt.logs) {
        check(
          !log.removed &&
            isAddressEqual(log.address, address) &&
            log.transactionHash === transactionHash &&
            log.transactionIndex === transactionIndex &&
            log.blockHash === blockHash &&
            log.blockNumber === blockNumber,
          "WRONG_EMITTER",
        );
        logs.push(log);
      }
    }
  }
  check(previous <= tip.number, "HEAD_BEHIND_PROOF");
  check(tip.number - previous + 1n >= BigInt(hubConfirmations), "AWAITING_CONFIRMATIONS");
  const funding = parseEventLogs({ abi: settlementEvents, eventName: "CampaignFunded", logs });
  check(
    funding.length === 2 &&
      funding.every(
        (e, i) =>
          e.args.campaignId === campaigns[i]?.campaignId &&
          e.args.owner === owner &&
          e.args.funding === 10n * unit &&
          e.args.termsHash === campaigns[i].termsHash,
      ),
    "WRONG_FUNDING",
  );
  const refund = orderReceipt(chainId, address, returned, logs);
  const sale = orderReceipt(chainId, address, kept, logs);
  check(
    refund?.status === "refunded" &&
      sale?.status === "finalized" &&
      refund.campaignId === a.campaignId &&
      sale.campaignId === b.campaignId &&
      refund.referrer === first &&
      sale.referrer === second,
    "WRONG_OUTCOME",
  );
  for (const order of [refund, sale]) {
    check(
      order.seller === owner &&
        order.buyer === buyer &&
        order.price === String(20n * unit) &&
        order.reward === String(2n * unit) &&
        order.credits.every((c) => c.withdrawn) &&
        order.pickup &&
        order.resolution,
      "WRONG_PAYOUT",
    );
    const unlockAt = BigInt(order.pickup.unlockAt);
    const resolvedAt = blocks.get(BigInt(order.resolution.block));
    const paymentAt = blocks.get(BigInt(order.payment.block));
    const pickupAt = blocks.get(BigInt(order.pickup.block));
    check(
      resolvedAt !== undefined && paymentAt !== undefined && pickupAt !== undefined,
      "INCOMPLETE_HISTORY",
    );
    check(
      BigInt(order.payment.pickupBy) === paymentAt + 900n &&
        unlockAt === pickupAt + 60n &&
        (order.status === "refunded" ? resolvedAt < unlockAt : resolvedAt >= unlockAt),
      "WRONG_DEADLINE",
    );
  }
  const deployment = transactions[0];
  check(deployment, "INCOMPLETE_TRANSACTIONS");
  const start = BigInt(deployment.block) - 1n;
  const end = previous;
  const at = { address, blockNumber: end };
  const historical = project(address, uniqueLogs(address, logs));
  const available = historical.campaigns.map((campaign, i) => {
    check(
      campaign.campaignId === campaigns[i]?.campaignId &&
        campaign.reserved === 0n &&
        campaign.reclaimed === 0n &&
        campaign.available === BigInt(i === 0 ? 10 : 8) * unit &&
        campaign.finalized + campaign.available === 10n * unit,
      "WRONG_BUDGET",
    );
    return String(campaign.available / unit);
  });
  const held = historical.rewardLiability;
  check(
    historical.paymentEscrow === 0n && historical.creditLiability === 0n && held === 18n * unit,
    "WRONG_BALANCE",
  );

  // Only an explicit archive limitation permits reconstruction. Timeouts,
  // missing receipts and contradictory historical values remain failures.
  async function archive<T>(query: Promise<T>): Promise<T | null> {
    try {
      return await query;
    } catch (error) {
      if (
        !(error instanceof BaseError) ||
        !/missing trie node|historical state (?:is )?(?:not available|unavailable|pruned)|state has been pruned|no state available for block/i.test(
          error.details,
        )
      )
        throw error;
      return null;
    }
  }
  const [authority, mode, code, balance, escrow, rewards, credits, budgets] = await Promise.all([
    archive(client.readContract({ ...at, abi: checkoutAbi, functionName: "PERMIT_SIGNER" })),
    archive(client.readContract({ ...at, abi: checkoutAbi, functionName: "MODE" })),
    archive(client.getCode(at)),
    archive(client.getBalance(at)),
    archive(client.readContract({ ...at, abi: liabilities, functionName: "paymentEscrow" })),
    archive(client.readContract({ ...at, abi: liabilities, functionName: "rewardLiability" })),
    archive(client.readContract({ ...at, abi: liabilities, functionName: "creditLiability" })),
    Promise.all(
      campaigns.map(({ campaignId }) =>
        archive(
          client.readContract({
            ...at,
            abi: checkoutAbi,
            functionName: "campaign",
            args: [campaignId],
          }),
        ),
      ),
    ),
  ]);
  check(
    (authority === null || authority === signer) && (mode === null || mode === policy),
    "WRONG_AUTHORITY",
  );
  check(
    (code === null || (code && keccak256(code) === proof.codeHash)) &&
      (escrow === null || escrow === 0n) &&
      (credits === null || credits === 0n) &&
      (balance === null || balance === held) &&
      (rewards === null || rewards === held),
    "WRONG_BALANCE",
  );
  for (const [i, value] of budgets.entries()) {
    if (value === null) continue;
    const [, budget] = value;
    const campaign = historical.campaigns[i];
    check(
      campaign &&
        budget.reserved === 0n &&
        budget.available === campaign.available &&
        budget.finalized === campaign.finalized,
      "WRONG_BUDGET",
    );
  }
  const fees = await Promise.all(
    (
      [
        [owner, -38n, 7n],
        [buyer, 15n, 6n],
        [second, 5n, 1n],
      ] as const
    ).map(async ([wallet, net, feeUnits]) => {
      const [before, after] = await Promise.all([
        archive(client.getBalance({ address: wallet, blockNumber: start })),
        archive(client.getBalance({ address: wallet, blockNumber: end })),
      ]);
      if (before === null || after === null) return null;
      const fee = before + net * unit - after;
      check(fee >= 0n, "WRONG_WALLET_DELTA");
      if (checkpoint) check(fee === feeUnits * unit, "WRONG_HUB_FEE");
      return fee;
    }),
  );
  const pruned = [
    authority,
    mode,
    code,
    balance,
    escrow,
    rewards,
    credits,
    ...budgets,
    ...fees,
  ].some((value) => value === null);
  let currentBlock = tip.number;
  let current: bigint;
  if (pruned) {
    // Establish that no transaction affecting this contract was omitted from
    // the run. Reconcile all subsequent events against current views separately.
    const observed = await client.getLogs({ address, fromBlock: start + 1n, toBlock: end });
    const merged = uniqueLogs(address, [...observed, ...logs]);
    check(
      merged.length === logs.length && merged.length === uniqueLogs(address, observed).length,
      "INCOMPLETE_HISTORY",
    );
    const latest = await reconcile(
      {
        pin: {
          contract: address,
          signer,
          codeHash: proof.codeHash,
          deployment: deployment.hash,
          deploymentBlock: deployment.block,
        },
        transport,
        path: ":memory:",
        expectedMode: policy,
        confirmations: 1,
        ...(checkpoint ? { checkpoint } : {}),
      },
      "rebuild",
    );
    check(latest.height >= end, "HEAD_BEHIND_PROOF");
    currentBlock = latest.height;
    current = latest.balance;
  } else {
    current = await client.getBalance({ address, blockNumber: tip.number });
    check((await client.getBlock({ blockNumber: tip.number })).hash === tip.hash, "REORG");
  }
  check((await client.getBlock({ blockNumber: end })).hash === logs.at(-1)?.blockHash, "REORG");
  return {
    chainId,
    contract: address,
    verifiedTransactions: transactions.length,
    transactionTimes: transactions.map(({ block }) => {
      const time = blocks.get(BigInt(block));
      check(time !== undefined, "INCOMPLETE_HISTORY");
      return new Date(Number(time) * 1000).toISOString();
    }),
    endBlock: String(end),
    availableUmec: available,
    orders: [refund.status, sale.status],
    receipts: [publicReceiptV1(refund, blocks), publicReceiptV1(sale, blocks)],
    withdrawalsUmec: expected.withdrawals,
    historicalState: pruned ? "reconstructed" : "archive",
    gasDebits: fees.includes(null) ? null : fees.map(String),
    heldUmec: String(held / unit),
    currentBlock: String(currentBlock),
    currentBalanceEvm: String(current),
  };
}
