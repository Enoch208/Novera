import { fileURLToPath } from "node:url";
import { readFile, writeFile } from "node:fs/promises";
import { isHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { run, type Setup } from "./funding.ts";
import { settle } from "./sale.ts";
import { check, hubTransport, hubBlockOne, safeError } from "./network.ts";

const local = (name: string) => fileURLToPath(new URL("../../" + name, import.meta.url));
const account = (key: string | undefined) => {
  check(isHex(key) && key.length === 66, "MISSING_TESTNET_CONFIGURATION");
  return privateKeyToAccount(key);
};
const save = (name: string, record: unknown) =>
  writeFile(local(name), JSON.stringify(record, null, 2) + "\n", { mode: 0o600 });

try {
  process.umask(0o077);
  const mode = process.argv[2];
  const setup: Setup = {
    transport: hubTransport(),
    checkpoint: hubBlockOne,
    maxGasPrice: 25n,
    owner: account(process.env.NOVERA_TESTNET_DEPLOYER_KEY),
    signer: account(process.env.NOVERA_PERMIT_SIGNER_KEY),
    path: local("checkout.sqlite"),
    statePath: local("me.sqlite"),
  };
  if (mode === "smoke") {
    const funding = JSON.parse(await readFile(local("me-funding.json"), "utf8"));
    const result = await settle(
      setup,
      funding,
      {
        buyer: account(process.env.NOVERA_TESTNET_BUYER_KEY),
        first: account(process.env.NOVERA_TESTNET_FIRST_REFERRER_KEY),
        second: account(process.env.NOVERA_TESTNET_REFERRER_KEY),
      },
      (step, hash) => console.log(step, hash),
    );
    await save("me-sale.json", result);
  } else {
    check(mode === "status" || mode === "fund", "EXPECTED_STATUS_FUND_OR_SMOKE");
    const result = await run(setup, mode === "fund");
    if (result.manifest) await save("me-funding.json", result.manifest);
    console.log(JSON.stringify(result, null, 2));
  }
} catch (error) {
  safeError(error);
}
