import { randomUUID } from "node:crypto";
import {
  eligibilityMode,
  hubFeeReserve,
  evmUnitsPerUmec,
  offerDraft,
  freezeDraft,
  walletMerchantScope,
} from "@novera/protocol";
import {
  getContractAddress,
  isAddressEqual,
  keccak256,
  type Address,
  type Hex,
  type Transport,
} from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { settlementReader } from "../../src/checkout/chain.ts";
import { createCheckout } from "../../src/checkout/service.ts";
import { verifyCall } from "../../src/checkout/receipts.ts";
import type { IdentityPolicy } from "../../src/identity/policy.ts";
import { chainId, check, connect, creation, head } from "./network.ts";
import { journal, submit } from "./submit.ts";

export type Setup = {
  owner: PrivateKeyAccount;
  signer: PrivateKeyAccount;
  transport: Transport;
  path: string;
  statePath: string;
  maxGasPrice: bigint;
  checkpoint?: Hex;
  // Present only for a contract that limits rewards by ME ID.
  identity?: (contract: Address) => IdentityPolicy;
};
type Draft = Awaited<ReturnType<ReturnType<typeof createCheckout>["prepare"]>>;
export const pilot = offerDraft.parse({
  item: "Jollof & grilled chicken",
  pickup: "Campus Kitchen · Main gate",
  price: 20,
  reward: 2,
  slots: 5,
  hours: 24,
  pickupMinutes: 15,
  holdSeconds: 60,
  status: "draft",
  mode: "wallet",
  deposit: 10,
});
const funding = BigInt(pilot.deposit) * evmUnitsPerUmec;

export async function run(setup: Setup, broadcast: boolean) {
  const { transport, owner, signer, path, statePath, maxGasPrice, checkpoint } = setup;
  check(owner.address !== signer.address, "SIGNER_MUST_BE_SEPARATE");
  const client = connect(transport);
  const address = getContractAddress({ from: owner.address, nonce: 0n });
  const identity = setup.identity?.(address);
  const mode = identity ? eligibilityMode.meId : eligibilityMode.wallet;
  const data = await creation(signer.address, mode);
  const [block, balance, price, nonce] = await Promise.all([
    head(client, checkpoint),
    client.getBalance({ address: owner.address }),
    client.getGasPrice(),
    client.getTransactionCount({ address: owner.address, blockTag: "pending" }),
  ]);
  const deployGas = nonce === 0 ? await client.estimateGas({ account: owner.address, data }) : 0n;
  const budget =
    hubFeeReserve(nonce === 0 ? 4_000_000n : 0n, price) +
    BigInt(Math.max(0, 3 - Math.max(1, nonce))) * (hubFeeReserve(600_000n, price) + funding);
  const status = {
    chainId,
    block: String(block.number),
    owner: owner.address,
    nonce,
    balance: String(balance),
    gasPrice: String(price),
    estimatedDeploymentGas: String(deployGas),
    fundingPerOffer: String(funding),
    reservedForRemainingCalls: String(budget),
    sufficient: balance >= budget,
  };
  if (!broadcast) return { status };
  check(price > 0n && price <= maxGasPrice, "GAS_LIMIT_EXCEEDED");
  check(balance >= budget, "INSUFFICIENT_TEST_FUNDS");
  const state = journal(statePath, owner, signer.address);
  try {
    const expiry = state.expiry(block.timestamp);
    const deployment = await submit(
      client,
      owner,
      state,
      0,
      { data, value: 0n },
      maxGasPrice,
      checkpoint,
    );
    check(
      deployment.contractAddress && isAddressEqual(deployment.contractAddress, address),
      "WRONG_DEPLOYMENT",
    );
    const code = await client.getCode({ address });
    check(code && code !== "0x", "EMPTY_CONTRACT");
    const read = settlementReader(transport, address, signer.address, mode);
    const scope = identity
      ? await identity.merchantScope(owner.address)
      : walletMerchantScope(owner.address);
    await read();
    const api = createCheckout({
      webOrigin: "https://localhost:3000",
      path,
      address,
      read,
      signer,
      ...(identity ? { identity } : {}),
    });
    try {
      const offers = [];
      for (const step of [1, 2]) {
        const saved = state.find(step);
        const draft: Draft = saved
          ? (JSON.parse(saved.proposal) as Draft)
          : await api.prepare(
              owner.address,
              randomUUID(),
              freezeDraft(pilot, BigInt(expiry) - 86400n),
            );
        const { transaction: tx, terms, permit } = draft;
        const id = terms.campaignId;
        check(
          tx.from === owner.address &&
            tx.to === address &&
            tx.chainId === chainId &&
            BigInt(tx.value) === funding &&
            terms.merchantScope === scope,
          "INVALID_FUNDING",
        );
        const receipt = await submit(
          client,
          owner,
          state,
          step,
          { to: address, data: tx.data, value: BigInt(tx.value) },
          maxGasPrice,
          checkpoint,
          JSON.stringify(draft),
        );
        const intent = {
          operation: "fund",
          id,
          campaignId: id,
          wallet: owner.address,
          value: tx.value,
          dataHash: keccak256(tx.data),
          termsHash: permit.termsHash,
        } as const;
        const { blockNumber, campaign } = await read({
          campaignId: id,
          item: pilot.item,
          termsHash: permit.termsHash,
          owner: owner.address,
        });
        const proof = await verifyCall(
          client,
          address,
          receipt.transactionHash,
          intent,
          blockNumber,
        );
        check(
          proof.status === "confirmed" &&
            campaign?.termsHash === permit.termsHash &&
            campaign.owner === owner.address &&
            campaign.merchantScope === terms.merchantScope &&
            campaign.price === 20n * evmUnitsPerUmec &&
            campaign.reward === 2n * evmUnitsPerUmec &&
            campaign.endsAt === BigInt(expiry) &&
            campaign.reserved !== undefined &&
            campaign.finalized !== undefined &&
            campaign.reclaimed !== undefined &&
            campaign.available + campaign.reserved + campaign.finalized + campaign.reclaimed ===
              funding,
          "FUNDING_NOT_CONFIRMED",
        );
        offers.push({
          campaignId: id,
          hash: receipt.transactionHash,
          block: proof.block,
          termsHash: permit.termsHash,
          gasUsed: proof.gasUsed,
          gasPrice: proof.gasPrice,
        });
      }
      const deploymentEntry = state.find(0);
      check(deploymentEntry, "MISSING_DEPLOYMENT");
      return {
        status,
        manifest: {
          schemaVersion: 1,
          chainId,
          mode: identity ? "meId" : "wallet",
          unit: "umec",
          evmUnitsPerUmec: String(evmUnitsPerUmec),
          depositPerOffer: String(funding),
          contract: address,
          owner: owner.address,
          signer: signer.address,
          codeHash: keccak256(code),
          creationHash: keccak256(data),
          deployment: deployment.transactionHash,
          deploymentBlock: String(deployment.blockNumber),
          deploymentGas: String(deployment.gasUsed),
          deploymentPrice: deploymentEntry.price,
          endsAt: expiry,
          offers,
        },
      };
    } finally {
      api.close();
    }
  } finally {
    state.close();
  }
}
