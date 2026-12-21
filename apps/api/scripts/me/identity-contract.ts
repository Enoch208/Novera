import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { DirectSecp256k1Wallet, Registry } from "@cosmjs/proto-signing";
import { defaultRegistryTypes, SigningStargateClient } from "@cosmjs/stargate";
import wasmTx from "cosmjs-types/cosmwasm/wasm/v1/tx.js";
import { isHex } from "viem";
import { z } from "zod";
import { check, safeError } from "./network.ts";

// Run and verify the contract that reads ME ID on ME Hub by itself. The people
// are the same testnet ME IDs as in the identity run. "outsider" has no ME ID.
const chain = "mechain_400-1";
const rpc = "https://beta-hub-26657.explorer-testnet.me";
const rest = "https://beta-hub-1317.explorer-testnet.me";
const keys = {
  shop: "NOVERA_ID_SHOP_KEY",
  ada: "NOVERA_ID_ADA_KEY",
  tobi: "NOVERA_ID_TOBI_KEY",
  buyer: "NOVERA_ID_BUYER_KEY",
  outsider: "NOVERA_ID_SIGNER_KEY",
} as const;
type Person = keyof typeof keys;
const wasmFile = new URL(
  "../../../../packages/me-id-contract/artifacts/novera_me_id_rewards.wasm",
  import.meta.url,
);
const recordFile = new URL("./testnet-me-id-contract.json", import.meta.url);
const price = "100000";
const reward = "10000";
const returnSeconds = 90;
const minimumFee = 10_000;
const umec = (amount: string) => [{ denom: "umec", amount }];

const account = z.string().regex(/^me1[0-9a-z]{38}$/);
const step = z.object({
  name: z.string(),
  by: z.string(),
  hash: z.string().regex(/^[0-9A-F]{64}$/),
  height: z.number().int().positive(),
  refusal: z.string().optional(),
});
const schema = z.object({
  schemaVersion: z.literal(1),
  network: z.literal("Meta Earth Hub testnet"),
  chainId: z.literal(chain),
  unit: z.literal("umec"),
  wasmSha256: z.string().regex(/^[0-9a-f]{64}$/),
  price: z.literal(price),
  reward: z.literal(reward),
  returnSeconds: z.literal(returnSeconds),
  accounts: z.object({
    shop: account,
    ada: account,
    tobi: account,
    buyer: account,
    outsider: account,
  }),
  codeId: z.string().optional(),
  contract: z.string().optional(),
  offer: z.number().optional(),
  steps: z.array(step),
});
type Proof = z.infer<typeof schema>;
const say = (...parts: string[]) => process.stdout.write(parts.join("\t") + "\n");
const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

async function get(path: string): Promise<unknown> {
  const response = await fetch(rest + path, {
    redirect: "error",
    signal: AbortSignal.timeout(12_000),
  });
  check(response.ok, "VERIFICATION_UNAVAILABLE");
  return response.json();
}
async function ask(contract: string, message: object) {
  const query = encodeURIComponent(Buffer.from(JSON.stringify(message)).toString("base64"));
  const path = "/cosmwasm/wasm/v1/contract/" + contract + "/smart/" + query;
  return z.object({ data: z.unknown() }).parse(await get(path)).data;
}

async function open(person: Person) {
  const key = process.env[keys[person]];
  check(isHex(key) && key.length === 66, "MISSING_IDENTITY_CONFIGURATION");
  const wallet = await DirectSecp256k1Wallet.fromKey(Buffer.from(key.slice(2), "hex"), "me");
  const [first] = await wallet.getAccounts();
  check(first, "MISSING_IDENTITY_CONFIGURATION");
  return { wallet, address: first.address };
}

async function live() {
  const registry = new Registry([
    ...defaultRegistryTypes,
    ["/cosmwasm.wasm.v1.MsgStoreCode", wasmTx.MsgStoreCode],
    ["/cosmwasm.wasm.v1.MsgInstantiateContract", wasmTx.MsgInstantiateContract],
    ["/cosmwasm.wasm.v1.MsgExecuteContract", wasmTx.MsgExecuteContract],
  ]);
  const wasm = await readFile(wasmFile);
  const people = {
    shop: await open("shop"),
    ada: await open("ada"),
    tobi: await open("tobi"),
    buyer: await open("buyer"),
    outsider: await open("outsider"),
  };
  const at = (person: Person) => people[person].address;
  const proof: Proof = existsSync(recordFile)
    ? schema.parse(JSON.parse(await readFile(recordFile, "utf8")))
    : {
        schemaVersion: 1,
        network: "Meta Earth Hub testnet",
        chainId: chain,
        unit: "umec",
        wasmSha256: sha256(wasm),
        price,
        reward,
        returnSeconds,
        accounts: {
          shop: at("shop"),
          ada: at("ada"),
          tobi: at("tobi"),
          buyer: at("buyer"),
          outsider: at("outsider"),
        },
        steps: [],
      };
  check(proof.wasmSha256 === sha256(wasm), "CONTRACT_FILE_CHANGED");
  const save = () => writeFile(recordFile, JSON.stringify(proof, null, 2) + "\n");

  const clients = new Map<Person, Promise<SigningStargateClient>>();
  function connection(person: Person) {
    const open =
      clients.get(person) ??
      SigningStargateClient.connectWithSigner(rpc, people[person].wallet, {
        registry,
        broadcastPollIntervalMs: 1_500,
      });
    clients.set(person, open);
    return open;
  }
  for (const person of ["shop", "buyer", "tobi", "outsider"] as const)
    check((await (await connection(person)).getChainId()) === chain, "WRONG_NETWORK");

  // Each finished step is saved, so a repeated run does not send it again.
  async function send(
    name: string,
    by: Person,
    typeUrl: string,
    value: object,
    { gas = 400_000, refusal }: { gas?: number; refusal?: string | undefined } = {},
  ) {
    if (proof.steps.some((done) => done.name === name)) return;
    const client = await connection(by);
    const fee = {
      amount: umec(String(Math.max(minimumFee, Math.ceil(gas * 0.02)))),
      gas: String(gas),
    };
    const result = await client.signAndBroadcast(at(by), [{ typeUrl, value }], fee);
    if (refusal ? !result.rawLog?.includes(refusal) : result.code !== 0) {
      say(name, "unexpected result", String(result.code), (result.rawLog ?? "").slice(0, 300));
      check(false, "UNEXPECTED_TRANSACTION_RESULT");
    }
    const find = (key: string) =>
      result.events.flatMap((event) => event.attributes).find((item) => item.key === key)?.value;
    if (name === "store") proof.codeId = find("code_id");
    if (name === "instantiate") proof.contract = find("_contract_address");
    if (name === "fund offer") proof.offer = Number(find("offer"));
    proof.steps.push({
      name,
      by,
      hash: result.transactionHash,
      height: result.height,
      ...(refusal && { refusal }),
    });
    await save();
    say(name, result.transactionHash, refusal ? "refused: " + refusal : "ok");
  }
  const execute = (
    name: string,
    by: Person,
    message: object,
    amount?: string,
    refusal?: string,
  ) => {
    check(proof.contract, "MISSING_CONTRACT");
    const value = {
      sender: at(by),
      contract: proof.contract,
      msg: Buffer.from(JSON.stringify(message)),
      funds: amount ? umec(amount) : [],
    };
    return send(name, by, "/cosmwasm.wasm.v1.MsgExecuteContract", value, { refusal });
  };
  const buy = (referrer: Person) => ({ buy: { offer: proof.offer, referrer: at(referrer) } });

  await send(
    "store",
    "shop",
    "/cosmwasm.wasm.v1.MsgStoreCode",
    { sender: at("shop"), wasmByteCode: wasm },
    { gas: 23_000_000 },
  );
  check(proof.codeId, "MISSING_CODE");
  await send("instantiate", "shop", "/cosmwasm.wasm.v1.MsgInstantiateContract", {
    sender: at("shop"),
    admin: "",
    codeId: BigInt(proof.codeId).toString(),
    label: "novera-me-id-rewards",
    msg: Buffer.from("{}"),
    funds: [],
  });
  // The budget holds exactly one reward.
  await execute(
    "fund offer",
    "shop",
    { create_offer: { price, reward, return_seconds: returnSeconds, min_level: 1 } },
    reward,
  );
  await execute("buy through Ada", "buyer", buy("ada"), price);
  await execute("return", "buyer", { return: { shop: at("shop") } });
  await execute("buy through Tobi", "buyer", buy("tobi"), price);
  await send("fund wallet without ME ID", "shop", "/cosmos.bank.v1beta1.MsgSend", {
    fromAddress: at("shop"),
    toAddress: at("outsider"),
    amount: umec("150000"),
  });
  await execute("buy without ME ID", "outsider", buy("ada"), price, "NO_ACTIVE_ME_ID");
  check(proof.contract, "MISSING_CONTRACT");
  const held = z
    .object({ returnable_until: z.number() })
    .parse(await ask(proof.contract, { order: { shop: at("shop"), buyer: at("buyer") } }));
  while (Date.now() / 1000 < held.returnable_until + 8) await wait(2_000);
  await execute("settle", "tobi", { settle: { shop: at("shop"), buyer: at("buyer") } });
  await execute(
    "buy again with the same ME ID",
    "buyer",
    buy("ada"),
    price,
    "ME_ID_ALREADY_USED_AT_THIS_SHOP",
  );
  await verify(proof);
}

// Read-only. Compares the record and the committed contract file with ME Hub.
async function verify(proof: Proof) {
  const { contract, codeId, accounts } = proof;
  check(contract && codeId && proof.steps.length === 10, "INCOMPLETE_RUN");
  const wasm = await readFile(wasmFile);
  const [info, code, order, offer, ...eligible] = await Promise.all([
    get("/cosmwasm/wasm/v1/contract/" + contract),
    get("/cosmwasm/wasm/v1/code/" + codeId),
    ask(contract, { order: { shop: accounts.shop, buyer: accounts.buyer } }),
    ask(contract, { offer: { id: proof.offer } }),
    ...Object.values(accounts).map((address) =>
      ask(contract, { eligibility: { address, min_level: 1 } }),
    ),
  ]);
  const { contract_info } = z
    .object({ contract_info: z.object({ code_id: z.string(), admin: z.string() }) })
    .parse(info);
  check(contract_info.code_id === codeId && contract_info.admin === "", "CONTRACT_MISMATCH");
  const { code_info } = z.object({ code_info: z.object({ data_hash: z.string() }) }).parse(code);
  check(
    code_info.data_hash.toLowerCase() === sha256(wasm) && proof.wasmSha256 === sha256(wasm),
    "CODE_MISMATCH",
  );
  const kept = z.object({ status: z.string(), referrer: z.string() }).parse(order);
  check(kept.status === "settled" && kept.referrer === accounts.tobi, "ORDER_MISMATCH");
  check(z.object({ available: z.literal("0") }).safeParse(offer).success, "OFFER_MISMATCH");
  const states = eligible.map((value) => z.object({ eligible: z.boolean() }).parse(value).eligible);
  check(states.join() === "true,true,true,true,false", "ME_ID_MISMATCH");
  await Promise.all(
    proof.steps.map(async (item) => {
      const { tx_response } = z
        .object({
          tx_response: z.object({
            txhash: z.string(),
            code: z.number(),
            height: z.string(),
            raw_log: z.string(),
          }),
        })
        .parse(await get("/cosmos/tx/v1beta1/txs/" + item.hash));
      check(
        tx_response.txhash === item.hash && Number(tx_response.height) === item.height,
        "TRANSACTION_MISMATCH",
      );
      check(
        item.refusal
          ? tx_response.code !== 0 && tx_response.raw_log.includes(item.refusal)
          : tx_response.code === 0,
        "TRANSACTION_RESULT_MISMATCH",
      );
    }),
  );
  say("Contract", contract);
  say("Code matches the repository", proof.wasmSha256);
  say("Transactions verified", String(proof.steps.length));
  say("Refused by the contract", String(proof.steps.filter((item) => item.refusal).length));
}

try {
  if (process.argv[2] === "run") await live();
  else await verify(schema.parse(JSON.parse(await readFile(recordFile, "utf8"))));
} catch (error) {
  safeError(error);
}
