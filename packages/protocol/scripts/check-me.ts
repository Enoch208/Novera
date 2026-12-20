import { parseArgs } from "node:util";
import { metaEarthTestnetConfig } from "../src/chains.ts";
import { checkTestnet } from "./probe.ts";

// The SDK default is HTTP. It is available only for this explicit read-only diagnostic.
const sdkDefault = "http://118.175.0.249:8545";

try {
  const { values } = parseArgs({ options: { "sdk-http": { type: "boolean" } } });
  const url = values["sdk-http"]
    ? sdkDefault
    : metaEarthTestnetConfig(process.env.ME_EVM_RPC_URL).evmRpcUrl;
  const result = await checkTestnet(url);
  console.log(
    JSON.stringify({
      checkedAt: new Date().toISOString(),
      transport: values["sdk-http"] ? "sdk-http" : "https",
      ...result,
    }),
  );
} catch (error) {
  if (error instanceof TypeError) {
    console.error("Run pnpm check:me with ME_EVM_RPC_URL set, or run pnpm check:me --sdk-http.");
  } else {
    console.error(error instanceof Error ? error.message : "Testnet check failed.");
  }
  process.exitCode = 1;
}
