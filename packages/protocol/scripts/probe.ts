import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { assertMetaEarthTestnet, metaEarthTestnetId } from "../src/chains.ts";

const quantityResponse = z.strictObject({
  jsonrpc: z.literal("2.0"),
  id: z.number().int(),
  result: z.string().regex(/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]{0,63})$/),
});

export async function checkTestnet(url: string) {
  let id = 0;
  async function read(method: "eth_chainId" | "eth_blockNumber"): Promise<bigint> {
    id++;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params: [] }),
        redirect: "error",
        signal: AbortSignal.timeout(5_000),
      });
      if (response.ok) {
        const reply = quantityResponse.safeParse(await response.json());
        if (reply.success && reply.data.id === id) return BigInt(reply.data.result);
      }
    } catch {
      // Do not include a provider URL or response body in diagnostic output.
    }
    throw new Error(`Could not read a valid ${method} response.`);
  }

  assertMetaEarthTestnet(await read("eth_chainId"));
  const first = await read("eth_blockNumber");
  for (let attempt = 0; attempt < 5; attempt++) {
    await delay(2_000);
    const latest = await read("eth_blockNumber");
    if (latest < first) throw new Error("Testnet block height decreased.");
    if (latest > first) {
      return {
        chainId: metaEarthTestnetId,
        firstBlock: String(first),
        latestBlock: String(latest),
      };
    }
  }
  throw new Error("No new block observed during the testnet check.");
}
