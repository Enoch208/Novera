import { readFile } from "node:fs/promises";
import { metaEarthTestnetConfig, metaEarthTestnetId, eligibilityMode } from "@novera/protocol";
import {
  createPublicClient,
  encodeDeployData,
  http,
  isHash,
  type Abi,
  type Address,
  type Hex,
  type Transport,
} from "viem";

export const chainId = metaEarthTestnetId;
export const hubBlockOne = "0xbb89ccca061f6a5353393ae17c6ea1d66c3fd1e40aaac2ab3fe71e5afc09fd9a";
export const hubRpc = "https://beta-hub-8545.explorer-testnet.me";
export const hubTransport = () =>
  http(metaEarthTestnetConfig(process.env.ME_EVM_RPC_URL ?? hubRpc).evmRpcUrl, {
    retryCount: 0,
    timeout: 12_000,
    fetchOptions: { redirect: "error" },
  });
export const connect = (transport: Transport) =>
  createPublicClient({ transport, pollingInterval: 800, cacheTime: 0 });
export type Client = ReturnType<typeof connect>;
export class SettlementFailure extends Error {}
// Do not classify a stale provider or a recently reorganized head as a
// contradiction of the recorded run. Never return raw RPC error details.
export function verificationFailure(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (error instanceof SettlementFailure) {
    if (
      [
        "STALE_RPC",
        "HEAD_BEHIND_PROOF",
        "AWAITING_CONFIRMATIONS",
        "REORG",
        "INCOMPLETE_HISTORY",
      ].includes(message)
    ) {
      return { status: "unavailable", exitCode: 2, code: message } as const;
    }
    return {
      status: "mismatch",
      exitCode: 1,
      code: /^[A-Z_]+$/.test(message) ? message : "VERIFICATION_MISMATCH",
    } as const;
  }
  if (
    [
      "LEDGER_MISMATCH",
      "INVALID_PUBLIC_RECEIPT",
      "Incomplete or inconsistent order history.",
      "Conflicting blocks. Refresh the receipt.",
    ].includes(message)
  ) {
    return { status: "mismatch", exitCode: 1, code: "LEDGER_MISMATCH" } as const;
  }
  return { status: "unavailable", exitCode: 2, code: "VERIFICATION_UNAVAILABLE" } as const;
}

export function check(condition: unknown, code: string): asserts condition {
  if (!condition) throw new SettlementFailure(code);
}

export async function head(client: Client, checkpoint?: Hex) {
  const [network, block, anchor] = await Promise.all([
    client.getChainId(),
    client.getBlock(),
    checkpoint && client.getBlock({ blockNumber: 1n }),
  ]);
  check(network === chainId && (!checkpoint || anchor?.hash === checkpoint), "WRONG_NETWORK");
  const now = BigInt(Math.floor(Date.now() / 1000));
  check(
    isHash(block.hash) && block.timestamp >= now - 120n && block.timestamp <= now + 30n,
    "STALE_RPC",
  );
  return block;
}

export async function creation(signer: Address, mode: 0 | 1 = eligibilityMode.wallet) {
  const file = new URL(
    "../../../../packages/contracts/out/NoveraSettlement.sol/NoveraSettlement.json",
    import.meta.url,
  );
  const { abi, bytecode } = JSON.parse(await readFile(file, "utf8")) as {
    abi: Abi;
    bytecode: { object: Hex };
  };
  return encodeDeployData({
    abi,
    bytecode: bytecode.object,
    args: [signer, mode],
  });
}

export function safeError(error: unknown) {
  // RPC errors can contain a complete signed payload or a credential-bearing URL.
  const message =
    error instanceof SettlementFailure
      ? error.message
      : "Settlement check failed. Check the RPC, local configuration and transaction receipts.";
  process.stderr.write(message + "\n");
  process.exitCode = 1;
}
