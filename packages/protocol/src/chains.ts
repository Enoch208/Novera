// https://docs.mec.me/docs/development-guides/developer-guide/js-sdk/
export const metaEarthTestnetId = 400;

// Hub exposes 8 decimals in its bank ledger and 18 over EVM JSON-RPC.
// One test unit in the merchant draft is one whole umec.
export const evmUnitsPerUmec = 10n ** 10n;

// ME Hub charges fees in whole bank units even when gas × price is smaller.
export function hubFeeReserve(gas: bigint, price: bigint) {
  return ((gas * price + evmUnitsPerUmec - 1n) / evmUnitsPerUmec) * evmUnitsPerUmec;
}

export function metaEarthTestnetConfig(rpcUrl: string | undefined) {
  const url = rpcUrl && URL.parse(rpcUrl);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.hash) {
    throw new RangeError(
      "Set ME_EVM_RPC_URL to a trusted HTTPS endpoint without credentials or fragments.",
    );
  }

  return {
    network: "testnet",
    evmChainId: metaEarthTestnetId,
    evmRpcUrl: url.href,
  } as const;
}

export function assertMetaEarthTestnet(chainId: bigint): void {
  if (chainId !== BigInt(metaEarthTestnetId)) {
    throw new RangeError(
      `Expected Meta Earth testnet chain ${metaEarthTestnetId}, received ${chainId}.`,
    );
  }
}
