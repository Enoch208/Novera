import { createPublicClient, custom, toHex, zeroHash, type Hex } from "viem";
import { it, expect } from "vitest";
import { checkRetry, simulate, type Call } from "../src/checkout/preflight.ts";

const snapshot = { blockNumber: 10n, blockHash: toHex(1n, { size: 32 }), timestamp: 100n };
const call: Call = {
  chainId: 400,
  from: toHex(1n, { size: 20 }),
  to: toHex(2n, { size: 20 }),
  value: "200000000000",
  data: "0x1234",
};
function client(balance = 210000000000n, hash = snapshot.blockHash) {
  const methods: string[] = [];
  const rpc = createPublicClient({
    transport: custom(
      {
        request({ method, params }: { method: string; params: unknown[] }) {
          methods.push(method);
          if (method === "eth_getBalance") return Promise.resolve(toHex(balance));
          if (method === "eth_gasPrice") return Promise.resolve("0x1");
          if (method === "eth_call" || method === "eth_estimateGas") {
            expect(params[0]).toMatchObject({
              data: call.data,
              from: call.from,
              to: call.to,
              value: toHex(BigInt(call.value)),
            });
            expect(params[1]).toBe("0xa");
            return Promise.resolve(method === "eth_call" ? "0x" : toHex(100001n));
          }
          if (method === "eth_getBlockByNumber")
            return Promise.resolve({ hash, number: "0xa", transactions: [] });
          return Promise.reject(Error("Unexpected RPC method"));
        },
      },
      { retryCount: 0 },
    ),
  });
  return { rpc, methods };
}
it("simulates at one height and reserves gas in whole Hub units", async () => {
  const { rpc, methods } = client();
  const result = await simulate(rpc, call, snapshot, 101n);
  expect(result).toMatchObject({
    status: "simulated",
    gasLimit: "120002",
    feeReserveEvm: "10000000000",
    requiredBalanceEvm: "210000000000",
    transaction: call,
  });
  expect(methods).toEqual([
    "eth_getBalance",
    "eth_gasPrice",
    "eth_call",
    "eth_estimateGas",
    "eth_getBlockByNumber",
  ]);
});
it("refuses an expired permit before making any wallet calls", async () => {
  const { rpc, methods } = client();
  await expect(simulate(rpc, call, snapshot, 100n)).rejects.toThrow("PERMIT_EXPIRED");
  expect(methods).toEqual([]);
});
it("only directs funding retries to a receipt on a canonical block, even after permit expiry", async () => {
  const id = toHex(42n, { size: 32 });
  let terms: Hex = zeroHash;
  let hash = snapshot.blockHash;
  const rpc = createPublicClient({
    cacheTime: 0,
    transport: custom(
      {
        request({ method, params }: { method: string; params: unknown[] }) {
          if (method === "eth_call") {
            expect(params[0]).toMatchObject({ to: call.to });
            expect(params[1]).toBe("0xa");
            return Promise.resolve(terms);
          }
          if (method === "eth_getBlockByNumber") {
            expect(params[0]).toBe("0xa");
            return Promise.resolve({ hash, number: "0xa", transactions: [] });
          }
          return Promise.reject(Error("Unexpected RPC method"));
        },
      },
      { retryCount: 0 },
    ),
  });
  const retry = () => checkRetry(rpc, call.to, "fund", id, snapshot, snapshot.timestamp);
  await expect(retry()).rejects.toThrow("PERMIT_EXPIRED");
  terms = toHex(7n, { size: 32 });
  await expect(retry()).rejects.toThrow("CHECK_FUNDING_STATUS");
  hash = toHex(2n, { size: 32 });
  await expect(retry()).rejects.toThrow("CHAIN_UNAVAILABLE");
});
it("rejects an insufficient fee reserve and a changed block", async () => {
  await expect(simulate(client(209999999999n).rpc, call, snapshot)).rejects.toThrow(
    "INSUFFICIENT_FUNDS",
  );
  await expect(
    simulate(client(undefined, toHex(2n, { size: 32 })).rpc, call, snapshot),
  ).rejects.toThrow("CHAIN_UNAVAILABLE");
});
