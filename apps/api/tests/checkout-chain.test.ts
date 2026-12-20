import { custom, padHex, toFunctionSelector, toHex } from "viem";
import { expect, it } from "vitest";
import { settlementReader } from "../src/checkout/chain.ts";

const address = toHex(1, { size: 20 });
const signer = toHex(2, { size: 20 });
const now = () => Math.floor(Date.now() / 1000);
type Chain = { chainId?: number; age?: number; mode?: number; changed?: boolean };

// Supply raw RPC replies so the same client formatting and ABI decoder run as in the API.
function reader({ chainId = 400, age = 0, mode = 0, changed = false }: Chain) {
  const transport = custom(
    {
      request({ method, params }: { method: string; params: unknown[] }) {
        return Promise.resolve().then(() => {
          if (method === "eth_chainId") return toHex(chainId);
          if (method === "eth_getBlockByNumber") {
            const latest = params[0] === "latest";
            if (!latest) expect(params[0]).toBe("0x14");
            return {
              timestamp: toHex(now() - age),
              number: "0x14",
              transactions: [],
              hash: toHex(!latest && changed ? 2 : 1, { size: 32 }),
            };
          }
          if (method === "eth_call") {
            expect(params[1]).toBe("0x14");
            const call = params[0] as { data: string; to: string };
            expect(call.to).toBe(address);
            if (call.data === toFunctionSelector("MODE()")) return toHex(mode, { size: 32 });
            expect(call.data).toBe(toFunctionSelector("PERMIT_SIGNER()"));
            return padHex(signer);
          }
          throw new Error("Unexpected request " + method);
        });
      },
    },
    { retryCount: 0 },
  );
  return settlementReader(transport, address, signer);
}

it("reads the signer and wallet mode at one stable block", async () => {
  expect(await reader({})()).toMatchObject({ blockNumber: 20n });
});

it.each([
  [{ chainId: 1 }, "CHAIN_UNAVAILABLE"],
  [{ age: 300 }, "CHAIN_UNAVAILABLE"],
  [{ age: -60 }, "CHAIN_UNAVAILABLE"],
  [{ changed: true }, "CHAIN_UNAVAILABLE"],
  [{ mode: 1 }, "SETTLEMENT_MISMATCH"],
] as const)("refuses an inconsistent signing context (%#)", async (chain, error) => {
  await expect(reader(chain)()).rejects.toThrow(error);
});
