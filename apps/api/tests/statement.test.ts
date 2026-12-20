import { metaEarthTestnetId } from "@novera/protocol";
import { toHex, zeroAddress } from "viem";
import { expect, it, vi } from "vitest";
import { statementReader } from "../src/ledger/account.ts";
import type { Snapshot } from "../src/ledger/sync.ts";

const contract = toHex(1, { size: 20 });
const hash = toHex(2, { size: 32 });
const latestHash = toHex(3, { size: 32 });
function block(): Snapshot {
  return {
    contract,
    chainId: metaEarthTestnetId,
    hash,
    latestHash,
    height: 25n,
    latest: 26n,
    confirmations: 2n,
    policy: 0,
    events: 0,
    timestamp: BigInt(Math.floor(Date.now() / 1000)),
    campaigns: [],
    receipts: [],
    credits: [],
    balance: 0n,
    paymentEscrow: 0n,
    creditLiability: 0n,
    rewardLiability: 0n,
    surplus: 0n,
  };
}
const expected = {
  contract,
  policy: 0,
  confirmations: 2,
  head: () =>
    Promise.resolve({ blockHash: latestHash, blockNumber: 26n, timestamp: block().timestamp }),
} as const;

it("coalesces concurrent settlement reads without reusing another wallet's statement", async () => {
  const snapshot = block();
  snapshot.campaigns.push({
    campaignId: hash,
    owner: contract,
    termsHash: hash,
    fundedAtBlock: 25n,
    endsAt: snapshot.timestamp,
    funding: { transaction: hash, block: "25", logIndex: 0 },
    deposit: 2n,
    available: 2n,
    reserved: 0n,
    finalized: 0n,
    reclaimed: 0n,
    closed: false,
  });
  snapshot.balance = snapshot.rewardLiability = 2n;
  const read = vi.fn(() => Promise.resolve(snapshot));
  const get = statementReader(read, expected);
  const [owner, other] = await Promise.all([get(contract), get(zeroAddress)]);
  expect(owner.campaigns).toHaveLength(1);
  expect(owner.campaigns[0]?.endsAt).toBe(String(snapshot.timestamp));
  expect(other.campaigns).toHaveLength(0);
  expect((await get(contract)).campaigns).toEqual(owner.campaigns);
  expect(read).toHaveBeenCalledTimes(1);
});

it.each(["expired", "future", "wrong contract", "policy", "shallow", "height"] as const)(
  "withholds %s snapshots and recovers after a fresh reconciliation",
  async (reason) => {
    const next = block();
    const bad = { ...next };
    switch (reason) {
      case "expired":
        bad.timestamp -= 151n;
        break;
      case "future":
        bad.timestamp += 120n;
        break;
      case "wrong contract":
        bad.contract = zeroAddress;
        break;
      case "policy":
        bad.policy = 1;
        break;
      case "shallow":
        bad.confirmations = 1n;
        bad.height = bad.latest;
        break;
      case "height":
        bad.latest += 5n;
        break;
    }
    const read = vi.fn(() => Promise.resolve(next)).mockResolvedValueOnce(bad);
    const get = statementReader(read, expected);
    await expect(get(contract)).rejects.toMatchObject({ status: 503, lastSyncedBlock: null });
    expect(await get(contract)).toMatchObject({ stale: false, latestBlock: "26", block: "25" });
  },
);
