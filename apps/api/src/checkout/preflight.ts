import {
  BaseError,
  ExecutionRevertedError,
  InsufficientFundsError,
  zeroHash,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { checkoutAbi, hubFeeReserve, metaEarthTestnetId } from "@novera/protocol";
import type { Snapshot } from "./chain.ts";
import { CheckoutError } from "./store.ts";

export type Call = { chainId: number; from: Address; to: Address; data: Hex; value: string };

// The wallet can broadcast successfully and close before returning its hash.
// Direct the caller to the receipt reader, which separately verifies finality.
export async function checkRetry(
  client: PublicClient,
  address: Address,
  operation: "fund" | "pay",
  id: Hex,
  { blockNumber, blockHash, timestamp }: Snapshot,
  deadline: bigint,
) {
  if (!blockHash) throw new CheckoutError(503, "CHAIN_UNAVAILABLE");
  const at = { address, abi: checkoutAbi, blockNumber, args: [id] } as const;
  const observed =
    operation === "fund"
      ? (await client.readContract({ ...at, functionName: "termsHashOf" })) !== zeroHash
      : (await client.readContract({ ...at, functionName: "order" }))[0].status !== 0;
  if ((await client.getBlock({ blockNumber })).hash !== blockHash)
    throw new CheckoutError(503, "CHAIN_UNAVAILABLE");
  if (observed)
    throw new CheckoutError(
      409,
      operation === "fund" ? "CHECK_FUNDING_STATUS" : "CHECK_ORDER_STATUS",
    );
  if (timestamp >= deadline) throw new CheckoutError(409, "PERMIT_EXPIRED");
}

// Simulate only a server-built call. Use the exact signer and native value the
// wallet will receive. The estimate is advisory and cannot reserve capacity.
export async function simulate(
  client: PublicClient,
  transaction: Call,
  snapshot: Snapshot,
  deadline?: bigint,
) {
  const { blockNumber, blockHash, timestamp } = snapshot;
  if (!blockHash || transaction.chainId !== metaEarthTestnetId)
    throw new CheckoutError(503, "CHAIN_UNAVAILABLE");
  if (deadline !== undefined && timestamp >= deadline)
    throw new CheckoutError(409, "PERMIT_EXPIRED");
  const { from: account, to, data } = transaction;
  const value = BigInt(transaction.value);
  const call = { account, to, data, value, blockNumber };
  const [balance, gasPrice] = await Promise.all([
    client.getBalance({ address: account, blockNumber }),
    client.getGasPrice(),
  ]);
  if (gasPrice <= 0n) throw new CheckoutError(503, "CHAIN_UNAVAILABLE");
  if (balance < value) throw new CheckoutError(409, "INSUFFICIENT_FUNDS");
  let estimate: bigint;
  try {
    await client.call(call);
    estimate = await client.estimateGas(call);
  } catch (error) {
    if (error instanceof BaseError) {
      if (error.walk((e) => e instanceof InsufficientFundsError) instanceof InsufficientFundsError)
        throw new CheckoutError(409, "INSUFFICIENT_FUNDS");
      if (
        error.walk((e) => e instanceof ExecutionRevertedError) instanceof ExecutionRevertedError ||
        /execution reverted/i.test(error.details)
      )
        throw new CheckoutError(409, "CALL_REVERTED");
    }
    throw new CheckoutError(503, "SIMULATION_UNAVAILABLE");
  }
  if (estimate <= 0n || (await client.getBlock({ blockNumber })).hash !== blockHash)
    throw new CheckoutError(503, "CHAIN_UNAVAILABLE");
  const gasLimit = (estimate * 12n + 9n) / 10n;
  const fee = hubFeeReserve(gasLimit, gasPrice);
  if (balance < value + fee) throw new CheckoutError(409, "INSUFFICIENT_FUNDS");
  return {
    status: "simulated" as const,
    blockNumber: String(blockNumber),
    blockHash,
    timestamp: String(timestamp),
    deadline: deadline === undefined ? null : String(deadline),
    transaction,
    gasEstimate: String(estimate),
    gasLimit: String(gasLimit),
    gasPrice: String(gasPrice),
    feeReserveEvm: String(fee),
    requiredBalanceEvm: String(value + fee),
  };
}
