import { describe, expect, it } from "vitest";
import { assertMetaEarthTestnet, metaEarthTestnetConfig } from "@novera/protocol";

describe("Meta Earth EVM testnet", () => {
  it("pairs an explicit HTTPS endpoint with the testnet chain ID", () => {
    expect(metaEarthTestnetConfig("https://rpc.example.org/evm")).toEqual({
      network: "testnet",
      evmChainId: 400,
      evmRpcUrl: "https://rpc.example.org/evm",
    });
  });

  it.each([
    undefined,
    "",
    "invalid",
    "http://rpc.example.org",
    "https://user:password@rpc.example.org",
    "https://rpc.example.org/#other",
  ])("rejects missing or unsafe endpoint configuration (%#)", (url) => {
    expect(() => metaEarthTestnetConfig(url)).toThrow(RangeError);
  });

  it("rejects the wrong chain, including local development networks", () => {
    expect(() => assertMetaEarthTestnet(400n)).not.toThrow();
    for (const id of [1n, 10143n, 31337n]) {
      expect(() => assertMetaEarthTestnet(id)).toThrow(RangeError);
    }
  });
});
