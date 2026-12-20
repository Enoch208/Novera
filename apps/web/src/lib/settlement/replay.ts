import { evmUnitsPerUmec, metaEarthTestnetId, readPublicReceiptV1 } from "@novera/protocol";
import { getAddress } from "viem";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

const rawAmount = z.string().regex(/^\d{1,78}$/);
const stamp = z.iso.datetime({ precision: 3 });
const transaction = z.strictObject({
  step: z.string(),
  hash: z.string().regex(/^0x[a-f0-9]{64}$/),
  block: rawAmount,
  timestampUtc: stamp,
});

export type Transaction = z.infer<typeof transaction>;
export type ReplayFrame = {
  title: string;
  detail: string;
  at: Transaction;
  blocked: boolean;
  available: readonly [string, string];
  reserved: readonly [string, string];
  held: string;
};
export type Replay = {
  buyer: string;
  price: string;
  reward: string;
  frames: ReplayFrame[];
};

type Manifest = {
  contract: string;
  buyer: string;
  transactions: { step: string; hash: string; block: string }[];
  expected: {
    depositPerOffer: string;
    balance: string;
    available: string[];
    withdrawals: string[];
    price: string;
    reward: string;
  };
};

function requireMatch(value: unknown): asserts value {
  if (!value) throw Error("Inconsistent testnet replay");
}

// Read only the public fields used by the page and the downloadable record.
// Wallet addresses and private order handles from the manifest stay on the server.
export function replayData(raw: unknown, manifest: Manifest) {
  const contract = getAddress(manifest.contract);
  const hash = transaction.shape.hash;
  const record = z
    .strictObject({
      version: z.literal(1),
      status: z.literal("historical"),
      participation: z.literal("internal testnet rehearsal"),
      network: z.literal("Meta Earth Hub testnet"),
      chainId: z.literal(metaEarthTestnetId),
      mode: z.literal("wallet"),
      contract: z.literal(contract),
      deploymentBlock: rawAmount,
      endBlock: rawAmount,
      startedUtc: stamp,
      endedUtc: stamp,
      abiHash: hash,
      codeHash: hash,
      creationHash: hash,
      unit: z.literal("umec"),
      evmUnitsPerUmec: z.literal(String(evmUnitsPerUmec)),
      heldUmec: rawAmount,
      availableUmec: z.array(rawAmount).length(2),
      withdrawalsUmec: z.array(rawAmount).length(3),
      receipts: z.tuple([z.unknown(), z.unknown()]),
      transactions: z.array(transaction).length(14),
      verify: z.literal("pnpm verify:me"),
    })
    .parse(raw);
  const { transactions, receipts: input } = record;
  const { expected } = manifest;
  requireMatch(
    isDeepStrictEqual(
      transactions.map(({ step, hash, block }) => ({ step, hash, block })),
      manifest.transactions,
    ),
  );
  const receiptA = readPublicReceiptV1(input[0], contract);
  const receiptB = readPublicReceiptV1(input[1], contract);
  const receipts = [receiptA, receiptB] as const;
  requireMatch(
    receiptA.status === "refunded" &&
      receiptB.status === "finalized" &&
      receiptA.seller === receiptB.seller,
  );
  const price = BigInt(expected.price);
  const reward = BigInt(expected.reward);
  const initial = BigInt(expected.depositPerOffer) / evmUnitsPerUmec;
  const left = initial - reward;
  const held = 2n * initial;
  const remaining = held - reward;
  requireMatch(
    initial * evmUnitsPerUmec === BigInt(expected.depositPerOffer) &&
      left >= 0n &&
      record.heldUmec === String(remaining) &&
      record.heldUmec === expected.balance,
  );
  requireMatch(
    isDeepStrictEqual(record.availableUmec, [String(initial), String(left)]) &&
      isDeepStrictEqual(record.availableUmec, expected.available),
  );
  requireMatch(isDeepStrictEqual(record.withdrawalsUmec, expected.withdrawals));
  for (const receipt of receipts) {
    requireMatch(
      receipt.mode === record.mode &&
        BigInt(receipt.price) === price * evmUnitsPerUmec &&
        BigInt(receipt.reward) === reward * evmUnitsPerUmec,
    );
    for (const event of receipt.timeline) {
      const tx = transactions.find((t) => t.hash === event.transaction);
      requireMatch(
        tx &&
          tx.block === event.block &&
          Date.parse(tx.timestampUtc) === Number(event.timestamp) * 1000,
      );
    }
    requireMatch(receipt.credits.every((c) => c.withdrawn));
  }
  function at(step: string) {
    const tx = transactions.find((t) => t.step === step);
    requireMatch(tx);
    return tx;
  }
  requireMatch(
    record.startedUtc === at("deploy").timestampUtc &&
      record.endedUtc === at("rewardWithdrawal").timestampUtc &&
      record.endBlock === at("rewardWithdrawal").block,
  );
  const first = {
    available: [String(left), String(initial)],
    reserved: [String(reward), "0"],
    held: String(held + price),
  } as const;
  const second = {
    available: [String(initial), String(left)],
    reserved: ["0", "0"],
    held: String(held + price),
  } as const;
  const replay: Replay = {
    buyer: manifest.buyer.slice(0, 6) + "…" + manifest.buyer.slice(-4),
    price: String(price),
    reward: String(reward),
    frames: [
      {
        ...first,
        at: at("firstPickup"),
        blocked: false,
        title: "Follow Ada’s link",
        detail:
          "The buyer paid " +
          String(price) +
          " umec and confirmed pickup. Campus Kitchen reserved " +
          String(reward) +
          " umec for Ada.",
      },
      {
        ...first,
        at: at("firstPickup"),
        blocked: true,
        title: "Another order is still open",
        detail:
          "Tobi’s offer has room, but this wallet already has a reward on hold at the same shop. No second payment.",
      },
      {
        at: at("refund"),
        blocked: false,
        title: "Return the first order",
        detail:
          "The shop approved a full refund. The buyer can withdraw " +
          String(price) +
          " umec. Ada’s " +
          String(reward) +
          " umec returned to offer A.",
        available: [String(initial), String(initial)],
        reserved: ["0", "0"],
        held: String(held + price),
      },
      {
        ...second,
        at: at("finalize"),
        blocked: false,
        title: "Buy through Tobi",
        detail:
          "After withdrawing the refund, the buyer bought lunch again. Once the return window closed, the shop received a credit of " +
          String(price) +
          " umec and Tobi received " +
          String(reward) +
          " umec.",
      },
      {
        ...second,
        at: at("finalize"),
        blocked: true,
        title: "One reward per buyer",
        detail:
          "This shop already rewarded the wallet’s first kept order. Ada’s next link can’t earn another reward.",
      },
      {
        ...second,
        held: String(remaining),
        at: at("rewardWithdrawal"),
        blocked: false,
        title: "One reward paid",
        detail:
          "The shop and Tobi withdrew their credits separately. The two offers still have " +
          String(remaining) +
          " umec available.",
      },
    ],
  };
  return { record: { ...record, receipts }, replay };
}
export type RecordData = ReturnType<typeof replayData>["record"];
