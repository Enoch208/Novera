import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { privateKeyToAccount } from "viem/accounts";
import { getAddress, isHex, isAddress, keccak256, zeroAddress } from "viem";
import { checkoutAbi } from "@novera/protocol";
import { connect, hubTransport, hubBlockOne, head, creation, check, safeError } from "./network.ts";
import { journal, submit } from "./submit.ts";

process.umask(0o077);
try {
  const key = process.env.NOVERA_TESTNET_DEPLOYER_KEY;
  const signerInput = process.argv[2];
  check(
    key &&
      isHex(key) &&
      key.length === 66 &&
      signerInput &&
      isAddress(signerInput) &&
      process.argv[3] === "--send-testnet",
    "EXPLICIT_TESTNET_DEPLOYMENT_REQUIRED",
  );
  const owner = privateKeyToAccount(key);
  const signer = getAddress(signerInput);
  check(signer !== zeroAddress && signer !== owner.address, "USE_SEPARATE_SIGNER");
  const client = connect(hubTransport());
  await head(client, hubBlockOne);
  const path = fileURLToPath(new URL("../../deployment.sqlite", import.meta.url));
  const data = await creation(signer);
  // Reserve one deployment nonce per owner and permit signer, including across restarts.
  const db = new DatabaseSync(path);
  db.exec(
    "CREATE TABLE IF NOT EXISTS deployments(owner TEXT,signer TEXT,nonce INTEGER NOT NULL,PRIMARY KEY(owner,signer),UNIQUE(owner,nonce)) STRICT",
  );
  const latest = await client.getTransactionCount({ address: owner.address, blockTag: "pending" });
  db.prepare("INSERT OR IGNORE INTO deployments VALUES (?,?,?)").run(owner.address, signer, latest);
  const row = db
    .prepare("SELECT nonce FROM deployments WHERE owner=? AND signer=?")
    .get(owner.address, signer);
  db.close();
  check(row && typeof row.nonce === "number", "NONCE_CONFLICT");
  const state = journal(path, owner, signer);
  try {
    const receipt = await submit(
      client,
      owner,
      state,
      row.nonce,
      { data, value: 0n },
      25n,
      hubBlockOne,
    );
    const address = receipt.contractAddress;
    check(address, "MISSING_CONTRACT");
    const at = { address, abi: checkoutAbi, blockNumber: receipt.blockNumber };
    const [code, authority, mode] = await Promise.all([
      client.getCode({ address, blockNumber: at.blockNumber }),
      client.readContract({ ...at, functionName: "PERMIT_SIGNER" }),
      client.readContract({ ...at, functionName: "MODE" }),
    ]);
    check(code && authority === signer && mode === 0, "DEPLOYMENT_MISMATCH");
    process.stdout.write(
      JSON.stringify({
        chainId: 400,
        mode: "wallet",
        address,
        signer,
        block: String(receipt.blockNumber),
        hash: receipt.transactionHash,
        codeHash: keccak256(code),
      }) + "\n",
    );
  } finally {
    state.close();
  }
} catch (error) {
  safeError(error);
}
