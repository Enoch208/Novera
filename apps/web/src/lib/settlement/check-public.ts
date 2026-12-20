import { createPublicClient, http, isAddressEqual, isHex, keccak256, type Address } from "viem";
import history from "../../../../api/scripts/me/testnet-history.json";

// A public static build can verify inclusion without running the checkout API.
// The deeper local verifier also replays calldata, balances and the ledger.
export async function checkPublic() {
  const client = createPublicClient({
    transport: http("https://beta-hub-8545.explorer-testnet.me", {
      retryCount: 0,
      timeout: 10000,
      fetchOptions: { credentials: "omit", referrerPolicy: "no-referrer", redirect: "error" },
    }),
    cacheTime: 0,
  });
  const address = history.contract as Address;
  const [chain, anchor, head, code] = await Promise.all([
    client.getChainId(),
    client.getBlock({ blockNumber: 1n }),
    client.getBlock(),
    client.getCode({ address }),
  ]);
  if (
    chain !== 400 ||
    anchor.hash !== "0xbb89ccca061f6a5353393ae17c6ea1d66c3fd1e40aaac2ab3fe71e5afc09fd9a" ||
    !code ||
    keccak256(code) !== history.codeHash ||
    head.number <= BigInt(history.endBlock)
  )
    throw Error("Network unavailable");
  for (let i = 0; i < history.transactions.length; i += 4) {
    const matches = await Promise.all(
      history.transactions.slice(i, i + 4).map(async (tx) => {
        if (!isHex(tx.hash)) return false;
        const receipt = await client.getTransactionReceipt({ hash: tx.hash });
        const block = await client.getBlock({ blockNumber: BigInt(tx.block) });
        if (
          receipt.transactionHash !== tx.hash ||
          receipt.status !== "success" ||
          receipt.blockNumber !== BigInt(tx.block) ||
          receipt.blockHash !== block.hash ||
          block.transactions[receipt.transactionIndex] !== tx.hash
        )
          return false;
        if (tx.step === "deploy")
          return !!receipt.contractAddress && isAddressEqual(receipt.contractAddress, address);
        if (tx.step === "buyerFloat" || tx.step === "referrerGas") return true;
        return (
          !!receipt.to &&
          isAddressEqual(receipt.to, address) &&
          receipt.logs.some((l) => isAddressEqual(l.address, address))
        );
      }),
    );
    if (!matches.every(Boolean)) return { status: "mismatch" as const };
  }
  const balance = await client.getBalance({ address, blockNumber: head.number });
  if ((await client.getBlock({ blockNumber: head.number })).hash !== head.hash)
    throw Error("Refresh the head");
  return {
    status: "receipts" as const,
    observed: {
      currentBlock: String(head.number),
      currentBalanceEvm: String(balance),
      checkedAt: new Date().toISOString(),
    },
  };
}
