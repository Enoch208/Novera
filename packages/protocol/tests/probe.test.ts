import { afterEach, describe, expect, it, vi } from "vitest";
import { checkTestnet } from "../scripts/probe.ts";

vi.mock("node:timers/promises", () => ({ setTimeout: async () => {} }));
afterEach(() => vi.unstubAllGlobals());

const url = "https://rpc.example.org/evm";

function serveQuantities(...results: string[]) {
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
    const { id, method } = JSON.parse(String(options.body));
    requests.push(method);
    return Response.json({ jsonrpc: "2.0", id, result: results.shift() });
  });
  return requests;
}

describe("read-only testnet check", () => {
  it("requires advancing heights and keeps them exact above Number.MAX_SAFE_INTEGER", async () => {
    const requests = serveQuantities(
      "0x190",
      "0x20000000000000",
      "0x20000000000000",
      "0x20000000000001",
    );
    await expect(checkTestnet(url)).resolves.toEqual({
      chainId: 400,
      firstBlock: "9007199254740992",
      latestBlock: "9007199254740993",
    });
    expect(requests).toEqual([
      "eth_chainId",
      "eth_blockNumber",
      "eth_blockNumber",
      "eth_blockNumber",
    ]);
  });

  it("stops before polling the wrong network", async () => {
    const requests = serveQuantities("0x1");
    await expect(checkTestnet(url)).rejects.toThrow("Expected Meta Earth testnet");
    expect(requests).toEqual(["eth_chainId"]);
  });

  it("stops polling when the height stays unchanged", async () => {
    serveQuantities("0x190", ...Array(6).fill("0x10"));
    await expect(checkTestnet(url)).rejects.toThrow("No new block");
  });

  it("reports a decreasing height", async () => {
    serveQuantities("0x190", "0xa", "0x9");
    await expect(checkTestnet(url)).rejects.toThrow("decreased");
  });

  it.each([
    { jsonrpc: "2.0", id: 2, result: "0x190" },
    { jsonrpc: "2.0", id: 1, result: "400" },
    { jsonrpc: "2.0", id: 1, result: "0x0190" },
    { jsonrpc: "2.0", id: 1, error: { code: -32601, message: "private detail" } },
  ])("rejects invalid responses without printing provider details (%#)", async (body) => {
    vi.stubGlobal("fetch", async () => Response.json(body));
    await expect(checkTestnet(url)).rejects.toThrow(
      /^Could not read a valid eth_chainId response\.$/,
    );
  });

  it("hides provider credentials on transport errors and forbids redirects", async () => {
    const fetch = vi.fn().mockRejectedValue(new Error("token=private"));
    vi.stubGlobal("fetch", fetch);
    await expect(checkTestnet(url)).rejects.toThrow(
      /^Could not read a valid eth_chainId response\.$/,
    );
    expect(fetch).toHaveBeenCalledWith(url, expect.objectContaining({ redirect: "error" }));
  });
});
