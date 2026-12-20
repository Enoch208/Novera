import {
  checkoutAbi,
  evmUnitsPerUmec as unit,
  hashCampaignTerms,
  orderReceipt,
  publicReceiptV1,
  settlementEvents,
  walletMerchantScope,
} from "@novera/protocol";
import {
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
type Proof = ReturnType<typeof manifest>;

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
      proof.mode === "wallet" &&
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
  const client = connect(transport);
  const tip = await head(client, checkpoint);
  if (compiled) check(keccak256(await creation(signer)) === proof.creationHash, "WRONG_BYTECODE");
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
        const [name, wallet, method, amount, to = address] = sequence[start + i]!;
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
            tx.blockHash === canonical.hash &&
            receipt.blockHash === canonical.hash &&
            receipt.blockNumber === blockNumber &&
            tx.blockNumber === blockNumber,
          "WRONG_TRANSACTION",
        );
        if (method === "deploy") {
          check(
            !tx.to &&
              receipt.contractAddress &&
              isAddressEqual(receipt.contractAddress, address) &&
              keccak256(tx.input) === proof.creationHash,
            "WRONG_DEPLOYMENT",
          );
        } else {
          check(tx.to && isAddressEqual(tx.to, to), "WRONG_RECIPIENT");
          if (method === "transfer") check(tx.input === "0x", "WRONG_TRANSFER");
          else {
            const call = decodeFunctionData({ abi: checkoutAbi, data: tx.input });
            check(call.functionName === method, "WRONG_METHOD");
            if (call.functionName === "createCampaign") {
              const [terms, permit] = call.args;
              const campaign = step === "fundA" ? a : b;
              check(
                terms.campaignId === campaign.campaignId &&
                  hashCampaignTerms(terms) === campaign.termsHash &&
                  terms.merchantScope === walletMerchantScope(owner) &&
                  terms.owner === owner &&
                  terms.mode === 0 &&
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
            log.blockHash === blockHash &&
            log.blockNumber === blockNumber,
          "WRONG_EMITTER",
        );
        logs.push(log);
      }
    }
  }
  check(previous <= tip.number, "HEAD_BEHIND_PROOF");
  const funding = parseEventLogs({ abi: settlementEvents, eventName: "CampaignFunded", logs });
  check(
    funding.length === 2 &&
      funding.every(
        (e, i) =>
          e.args.campaignId === campaigns[i]!.campaignId &&
          e.args.owner === owner &&
          e.args.funding === 10n * unit &&
          e.args.termsHash === campaigns[i]!.termsHash,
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
    const resolvedAt = blocks.get(BigInt(order.resolution.block))!;
    check(
      BigInt(order.payment.pickupBy) === blocks.get(BigInt(order.payment.block))! + 900n &&
        unlockAt === blocks.get(BigInt(order.pickup.block))! + 60n &&
        (order.status === "refunded" ? resolvedAt < unlockAt : resolvedAt >= unlockAt),
      "WRONG_DEADLINE",
    );
  }
  const [authority, mode] = await Promise.all([
    client.readContract({
      address,
      abi: checkoutAbi,
      functionName: "PERMIT_SIGNER",
      blockNumber: previous,
    }),
    client.readContract({ address, abi: checkoutAbi, functionName: "MODE", blockNumber: previous }),
  ]);
  check(authority === signer && mode === 0, "WRONG_AUTHORITY");
  const start = BigInt(transactions[0]!.block) - 1n;
  const end = previous;
  const at = { address, blockNumber: end };
  const [code, held, escrow, rewards, credits, available, current] = await Promise.all([
    client.getCode(at),
    client.getBalance(at),
    client.readContract({ ...at, abi: liabilities, functionName: "paymentEscrow" }),
    client.readContract({ ...at, abi: liabilities, functionName: "rewardLiability" }),
    client.readContract({ ...at, abi: liabilities, functionName: "creditLiability" }),
    Promise.all(
      campaigns.map(async ({ campaignId }, i) => {
        const [, budget] = await client.readContract({
          ...at,
          abi: checkoutAbi,
          functionName: "campaign",
          args: [campaignId],
        });
        check(
          budget.reserved === 0n &&
            budget.available === BigInt(expected.available[i]!) * unit &&
            budget.finalized + budget.available === 10n * unit,
          "WRONG_BUDGET",
        );
        return String(budget.available / unit);
      }),
    ),
    client.getBalance({ address, blockNumber: tip.number }),
  ]);
  check(
    code &&
      keccak256(code) === proof.codeHash &&
      escrow === 0n &&
      credits === 0n &&
      held === 18n * unit &&
      rewards === held,
    "WRONG_BALANCE",
  );
  const fees = await Promise.all(
    [owner, buyer, second].map(async (wallet, i) => {
      const [before, after] = await Promise.all(
        [start, end].map((blockNumber) => client.getBalance({ address: wallet, blockNumber })),
      );
      // Net transfers exclude gas. This run uses three dedicated senders.
      const net = [-38n, 15n, 5n][i]! * unit;
      const fee = before! + net - after!;
      check(fee >= 0n, "WRONG_WALLET_DELTA");
      if (checkpoint) check(fee === [7n, 6n, 1n][i]! * unit, "WRONG_HUB_FEE");
      return fee;
    }),
  );
  check((await client.getBlock({ blockNumber: end })).hash === logs.at(-1)?.blockHash, "REORG");
  return {
    chainId,
    contract: address,
    verifiedTransactions: transactions.length,
    endBlock: String(end),
    availableUmec: available,
    orders: [refund.status, sale.status],
    receipts: [publicReceiptV1(refund, blocks), publicReceiptV1(sale, blocks)],
    withdrawalsUmec: expected.withdrawals,
    gasDebits: fees.map(String),
    heldUmec: String(held / unit),
    currentBlock: String(tip.number),
    currentBalanceEvm: String(current),
  };
}
