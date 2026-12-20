// https://docs.mec.me/docs/development-guides/developer-guide/js-sdk/
export const metaEarthTestnetId = 400;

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
