import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import {
  BaseError,
  ContractFunctionRevertedError,
  createTestClient,
  hashTypedData,
  http,
  parseEventLogs,
  publicActions,
  toHex,
  walletActions,
  type Abi,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import {
  eligibilityMode,
  hashCampaignTerms,
  merchantPermitData,
  orderPermitData,
  permitDomain,
  policyVersion,
  walletBuyerTag,
  walletMerchantScope,
  type CampaignTerms,
} from "../src/permits.ts";

const artifact = new URL(
  "../../contracts/out/NoveraSettlement.sol/NoveraSettlement.json",
  import.meta.url,
);
const { abi, bytecode } = JSON.parse(await readFile(artifact, "utf8")) as {
  abi: Abi;
  bytecode: { object: Hex };
};
const account = () => privateKeyToAccount(generatePrivateKey());
const id = (value: number) => toHex(value, { size: 32 });

async function exercise(port: number) {
  const client = createTestClient({
    chain: foundry,
    mode: "anvil",
    transport: http(`http://127.0.0.1:${port}`, { retryCount: 0, timeout: 5_000 }),
    cacheTime: 0,
    pollingInterval: 50,
  })
    .extend(publicActions)
    .extend(walletActions);
  const chainId = await client.getChainId();
  assert.equal(chainId, foundry.id);
  const signer = account();
  const owner = account();
  const buyer = account();
  const first = account();
  const second = account();
  for (const user of [owner, buyer, second]) {
    await client.setBalance({ address: user.address, value: 10n ** 20n });
  }
  const hash = await client.deployContract({
    account: owner,
    abi,
    bytecode: bytecode.object,
    args: [signer.address, eligibilityMode.wallet],
  });
  const deployment = await client.waitForTransactionReceipt({ hash, timeout: 10_000 });
  assert.equal(deployment.status, "success");
  const address = deployment.contractAddress;
  assert(address);
  const contract = { abi, address };
  const domain = permitDomain(chainId, address);
  const now = (await client.getBlock()).timestamp;
  const scope = walletMerchantScope(owner.address);

  const read = (functionName: string, ...args: unknown[]) =>
    client.readContract({ ...contract, functionName, args });

  async function send(user: PrivateKeyAccount, functionName: string, args: unknown[], value = 0n) {
    const hash = await client.writeContract({
      ...contract,
      account: user,
      functionName,
      args,
      value,
    });
    const receipt = await client.waitForTransactionReceipt({ hash, timeout: 10_000 });
    assert.equal(receipt.status, "success", functionName);
    return receipt;
  }

  async function fund(n: number) {
    const terms: CampaignTerms = {
      campaignId: id(n),
      itemCommitment: id(n + 10),
      owner: owner.address,
      merchantScope: scope,
      mode: eligibilityMode.wallet,
      price: 20n,
      reward: 2n,
      endsAt: now + 3600n,
      pickupSeconds: 300,
      holdSeconds: 60,
      policyVersion,
    };
    const termsHash = hashCampaignTerms(terms);
    assert.equal(await read("hashCampaignTerms", terms), termsHash);
    const permit = {
      owner: owner.address,
      merchantScope: scope,
      mode: terms.mode,
      termsHash,
      fundingAmount: 10n,
      nonce: id(100 + n),
      deadline: now + 120n,
    };
    const data = merchantPermitData(domain, permit);
    assert.equal(await read("merchantDigest", permit), hashTypedData(data));
    const signature = await signer.signTypedData(data);
    await send(owner, "createCampaign", [terms, permit, signature], permit.fundingAmount);
    return { ...terms, termsHash };
  }

  async function quote(
    n: number,
    campaign: Awaited<ReturnType<typeof fund>>,
    referrer: PrivateKeyAccount,
  ) {
    const permit = {
      orderId: id(200 + n),
      campaignId: campaign.campaignId,
      termsHash: campaign.termsHash,
      merchantScope: scope,
      buyer: buyer.address,
      buyerTag: walletBuyerTag(scope, buyer.address),
      referrer: referrer.address,
      linkCommitment: id(300 + n),
      price: campaign.price,
      reward: campaign.reward,
      nonce: id(400 + n),
      deadline: (await client.getBlock()).timestamp + 120n,
    };
    const data = orderPermitData(domain, permit);
    assert.equal(await read("orderDigest", permit), hashTypedData(data));
    return { permit, signature: await signer.signTypedData(data) };
  }

  async function expectRejected(q: Awaited<ReturnType<typeof quote>>, reason: string) {
    await assert.rejects(
      client.simulateContract({
        ...contract,
        account: buyer.address,
        functionName: "pay",
        args: [q.permit, q.signature],
        value: q.permit.price,
      }),
      (err: unknown) => {
        if (!(err instanceof BaseError)) return false;
        const revert = err.walk((cause) => cause instanceof ContractFunctionRevertedError);
        return revert instanceof ContractFunctionRevertedError && revert.data?.errorName === reason;
      },
    );
    assert.equal(await read("nonceUsed", q.permit.nonce), false);
  }

  async function withdraw(
    receipt: Awaited<ReturnType<typeof send>>,
    user: PrivateKeyAccount,
    amount: bigint,
  ) {
    const credits = parseEventLogs({ abi, logs: receipt.logs, eventName: "CreditIssued" });
    const credit = credits
      .map((log) => log.args as unknown as { payee: Hex; allocationId: Hex; amount: bigint })
      .find((entry) => entry.payee === user.address);
    assert(credit);
    assert.equal(credit.amount, amount);
    const before = await client.getBalance({ address: user.address });
    const payment = await send(user, "withdraw", [credit.allocationId]);
    const after = await client.getBalance({ address: user.address });
    assert.equal(after - before + payment.gasUsed * payment.effectiveGasPrice, amount);
    assert.equal(await read("claimable", user.address), 0n);
  }

  const a = await fund(1);
  const b = await fund(2);
  const one = await quote(1, a, first);
  const two = await quote(2, b, second);
  await send(buyer, "pay", [one.permit, one.signature], one.permit.price);
  await expectRejected(two, "RewardPending");
  await send(buyer, "confirmPickup", [one.permit.orderId]);
  const refund = await send(owner, "refund", [one.permit.orderId]);
  await withdraw(refund, buyer, 20n);
  assert.equal(await read("claimable", first.address), 0n);

  await send(buyer, "pay", [two.permit, two.signature], two.permit.price);
  await send(buyer, "confirmPickup", [two.permit.orderId]);
  await client.increaseTime({ seconds: 60 });
  await client.mine({ blocks: 1 });
  const settlement = await send(buyer, "finalize", [two.permit.orderId]);
  await expectRejected(await quote(3, a, first), "RewardAlreadyEarned");
  await withdraw(settlement, second, 2n);
  await withdraw(settlement, owner, 20n);
  const balance = await client.getBalance({ address });
  assert.equal(balance, 18n);
  assert.equal(await read("rewardLiability"), balance);
  assert.equal(await read("paymentEscrow"), 0n);
  assert.equal(await read("creditLiability"), 0n);
  console.log(
    JSON.stringify({
      network: "local-anvil",
      chainId,
      address,
      refund: refund.transactionHash,
      finalized: settlement.transactionHash,
      remainingBaseUnits: String(balance),
    }),
  );
}

// Only connect to a freshly launched loopback node. No wallet or environment secrets are needed.
const node = spawn(
  "anvil",
  [
    "--host",
    "127.0.0.1",
    "--port",
    "0",
    "--accounts",
    "0",
    "--no-cors",
    "--chain-id",
    String(foundry.id),
    "--hardfork",
    "paris",
  ],
  { stdio: ["ignore", "pipe", "inherit"] },
);
await once(node, "spawn");
const exited = once(node, "exit");
const lines = createInterface({ input: node.stdout });
const timer = setTimeout(() => node.kill(), 10_000);
try {
  let port = 0;
  for await (const line of lines) {
    const listening = line.match(/Listening on 127\.0\.0\.1:(\d+)/);
    if (listening) {
      port = Number(listening[1]);
      break;
    }
  }
  clearTimeout(timer);
  assert(port, "Anvil did not open a local port.");
  node.stdout.resume();
  await exercise(port);
} finally {
  clearTimeout(timer);
  node.kill();
  await exited;
}
