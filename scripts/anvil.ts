import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

export async function withAnvil(
  chainId: number,
  exercise: (port: number) => Promise<void>,
  hardfork: "paris" | "cancun" = "paris",
  genesisTime?: number,
) {
  // Only connect to a freshly launched loopback node. No wallet or environment secrets are needed.
  const node = spawn(
    "anvil",
    [
      "--host",
      "127.0.0.1",
      "--port",
      "0",
      "--accounts",
      "0",
      "--no-cors",
      "--chain-id",
      String(chainId),
      "--hardfork",
      hardfork,
      ...(genesisTime === undefined ? [] : ["--timestamp", String(genesisTime)]),
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  await once(node, "spawn");
  const exited = once(node, "exit");
  const lines = createInterface({ input: node.stdout });
  const timer = setTimeout(() => node.kill(), 10_000);
  try {
    let port = 0;
    for await (const line of lines) {
      const listening = line.match(/Listening on 127\.0\.0\.1:(\d+)/);
      if (listening) {
        port = Number(listening[1]);
        break;
      }
    }
    clearTimeout(timer);
    assert(port, "Anvil did not open a local port.");
    node.stdout.resume();
    await exercise(port);
  } finally {
    clearTimeout(timer);
    node.kill();
    await exited;
  }
}
