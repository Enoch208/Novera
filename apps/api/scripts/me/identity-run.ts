import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { evmUnitsPerUmec, metaEarthTestnetId } from "@novera/protocol";
import {
  createWalletClient,
  defineChain,
  isHex,
  type Address,
  type Hex,
  type Transport,
} from "viem";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { hubLookup } from "../../src/identity/hub.ts";
import { identityPolicy } from "../../src/identity/policy.ts";
import { run, type Setup } from "./funding.ts";
import { check, connect, head, hubBlockOne, hubTransport, safeError } from "./network.ts";
import { manifest, verify, type Proof } from "./proof.ts";
import { settle } from "./sale.ts";

// The same order story as the recorded wallet run, on a contract that limits
// rewards by ME ID. Each person is one testnet ME ID bound to one EVM wallet.
const people = ["shop", "ada", "tobi", "buyer"] as const;
type Person = (typeof people)[number];
const names = {
  shop: "NOVERA_ID_SHOP_KEY",
  ada: "NOVERA_ID_ADA_KEY",
  tobi: "NOVERA_ID_TOBI_KEY",
  buyer: "NOVERA_ID_BUYER_KEY",
  signer: "NOVERA_ID_SIGNER_KEY",
  tag: "NOVERA_ID_TAG_KEY",
} as const;
export const claimPage = "https://www.mec.me/en-US/faucet";
const local = (name: string) => fileURLToPath(new URL("../../" + name, import.meta.url));
const record = new URL("./testnet-me-id.json", import.meta.url);
const float = 1_000_000n * evmUnitsPerUmec; // 0.01 test MEC
const hubChain = "mechain_400-1";

export async function hub() {
  const { MetaEarthSDK } = await import("meta-earth-js-sdk");
  const sdk = new MetaEarthSDK({
    config: { network: "testnet", layer: "hub", debug: false, timeout: 12_000 },
  });
  await sdk.initialize();
  // SDK 1.0.1 signs Hub transactions for "me-chain", which the testnet rejects.
  const open = sdk.wallet.createDirectSecp256k1Wallet.bind(sdk.wallet);
  sdk.wallet.createDirectSecp256k1Wallet = async (options) => {
    const signer = await open(options);
    const sign = signer.signDirect.bind(signer);
    const signDirect: typeof sign = (address, doc) => sign(address, { ...doc, chainId: hubChain });
    return Object.assign(signer, { signDirect });
  };
  return sdk;
}
type Hub = Awaited<ReturnType<typeof hub>>;

// One key has two Hub addresses. The ME ID belongs to the main account and the
// EVM wallet is its sub-account.
export async function addresses(sdk: Hub, key: Hex) {
  const [main, sub] = await Promise.all([
    sdk.wallet.createPrivateKeyWallet(key.slice(2), "cosmos"),
    sdk.wallet.createPrivateKeyWallet(key.slice(2), "eth"),
  ]);
  const evm = privateKeyToAccount(key).address;
  check(sdk.wallet.convert0xToMeAddress(evm) === sub.address, "WRONG_SUB_ACCOUNT");
  return {
    evm,
    main: main.address,
    sub: sub.address,
    mainEvm: sdk.wallet.convertMeTo0xAddress(main.address) as Address,
  };
}

// Send only what is missing, so a repeated run does not pay twice.
export async function topUp(
  transport: Transport,
  payer: PrivateKeyAccount,
  targets: Address[],
  maxGasPrice: bigint,
  checkpoint?: Hex,
) {
  const client = connect(transport);
  await head(client, checkpoint);
  const chain = defineChain({
    id: metaEarthTestnetId,
    name: "ME Hub testnet",
    nativeCurrency: { name: "MEC", symbol: "MEC", decimals: 18 },
    rpcUrls: { default: { http: [] } },
  });
  const wallet = createWalletClient({ account: payer, chain, transport });
  const sent: Hex[] = [];
  for (const to of targets) {
    if ((await client.getBalance({ address: to })) >= float / 2n) continue;
    const gasPrice = await client.getGasPrice();
    check(gasPrice > 0n && gasPrice <= maxGasPrice, "GAS_LIMIT_EXCEEDED");
    const hash = await wallet.sendTransaction({ to, value: float, gasPrice, type: "legacy" });
    const receipt = await client.waitForTransactionReceipt({ hash, timeout: 90_000 });
    check(receipt.status === "success", "TOP_UP_REVERTED");
    sent.push(hash);
  }
  return sent;
}

function key(name: string): Hex {
  const value = process.env[name];
  check(isHex(value) && value.length === 66, "MISSING_IDENTITY_CONFIGURATION");
  return value;
}
const say = (...parts: string[]) => process.stdout.write(parts.join("\t") + "\n");

async function prepare() {
  const path = local(".env.identity");
  if (!existsSync(path)) {
    const lines = Object.values(names).map((name) => name + "=" + generatePrivateKey());
    await writeFile(path, lines.join("\n") + "\n", { mode: 0o600, flag: "wx" });
  }
  process.loadEnvFile(path);
  const sdk = await hub();
  say(
    "Request an advanced testnet ME ID for each address at " + claimPage + " (Testnet ME ID tab)",
  );
  for (const person of people) say(person, (await addresses(sdk, key(names[person]))).main);
}

async function status(sdk: Hub) {
  const lookup = hubLookup();
  const rows = await Promise.all(
    people.map(async (person) => {
      const at = await addresses(sdk, key(names[person]));
      const main = await sdk.identity.getMeIdByAddress(at.main, "hub");
      return { person, ...at, issued: main.hasMeId, wallet: await lookup(at.evm) };
    }),
  );
  for (const row of rows)
    say(row.person, row.main, row.issued ? "ME ID issued" : "no ME ID yet", "wallet " + row.wallet);
  return rows;
}

async function live(sdk: Hub) {
  const rows = await status(sdk);
  check(
    rows.every((row) => row.issued),
    "ME_ID_NOT_ISSUED",
  );
  const transport = hubTransport();
  const wallets = Object.fromEntries(
    people.map((person) => [person, privateKeyToAccount(key(names[person]))]),
  ) as Record<Person, PrivateKeyAccount>;
  const unbound = rows.filter((row) => row.wallet !== "linked");
  const targets = [...unbound.map((row) => row.mainEvm), wallets.shop.address];
  const payer = privateKeyToAccount(key("NOVERA_TESTNET_DEPLOYER_KEY"));
  for (const hash of await topUp(transport, payer, targets, 25n, hubBlockOne)) say("gas", hash);
  const lookup = hubLookup();
  for (const row of unbound) {
    say(
      "bind " + row.person,
      await sdk.identity.bindSubAccount({ creator: row.main, subAccount: row.sub }),
    );
    for (let attempt = 0; (await lookup(row.evm)) !== "linked"; attempt++) {
      check(attempt < 20, "BINDING_NOT_VISIBLE");
      await wait(3_000);
    }
  }
  const setup: Setup = {
    transport,
    checkpoint: hubBlockOne,
    maxGasPrice: 25n,
    owner: wallets.shop,
    signer: privateKeyToAccount(key(names.signer)),
    path: local("identity-checkout.sqlite"),
    statePath: local("identity-run.sqlite"),
    identity: (contract) => identityPolicy(contract, key(names.tag)),
  };
  const { manifest: funding } = await run(setup, true);
  check(funding, "INCOMPLETE_FUNDING");
  say("contract", funding.contract);
  const sale = await settle(
    setup,
    funding,
    { buyer: wallets.buyer, first: wallets.ada, second: wallets.tobi },
    (step, hash) => {
      say(step, hash);
    },
  );
  // Addresses and transactions only. ME ID numbers never leave the resolver.
  await writeFile(record, JSON.stringify(manifest(funding, sale), null, 2) + "\n");
  await wait(12_000);
  await confirm();
}

async function confirm() {
  const proof = JSON.parse(await readFile(record, "utf8")) as Proof;
  check(proof.mode === "meId", "INVALID_RUN");
  const result = await verify(proof, hubTransport(), hubBlockOne);
  const linked = await Promise.all(
    [proof.owner, proof.first, proof.second, proof.buyer].map(hubLookup()),
  );
  check(
    linked.every((state) => state === "linked"),
    "ME_ID_NOT_LINKED",
  );
  say("Contract policy", "one reward per ME ID");
  say("Contract", proof.contract);
  say("Transactions verified", String(result.verifiedTransactions));
  say("Orders", result.orders.join(", "));
  say("Wallets with an active ME ID", String(linked.length));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.umask(0o077);
    const mode = process.argv[2];
    if (mode === "prepare") await prepare();
    else if (mode === "verify") await confirm();
    else {
      check(mode === "status" || mode === "run", "EXPECTED_PREPARE_STATUS_RUN_OR_VERIFY");
      const sdk = await hub();
      await (mode === "run" ? live(sdk) : status(sdk));
    }
  } catch (error) {
    safeError(error);
  }
}
