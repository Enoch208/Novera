import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { chromium, type Browser } from "playwright-core";

export async function withProductionWeb(
  port: number,
  contract: string,
  run: (origin: string, browser: Browser) => Promise<void>,
) {
  const web = spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", "0"],
    {
      cwd: new URL("../../../web/", import.meta.url),
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        NEXT_TELEMETRY_DISABLED: "1",
        NOVERA_API_ORIGIN: "http://127.0.0.1:" + String(port),
        NOVERA_SETTLEMENT_ADDRESS: contract,
      },
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  const exited = once(web, "exit");
  const timeout = setTimeout(() => web.kill(), 30_000);
  try {
    const lines = createInterface({ input: web.stdout });
    let origin: string | undefined;
    for await (const line of lines) {
      origin = /http:\/\/127\.0\.0\.1:\d+/.exec(line)?.[0] ?? origin;
      if (origin && line.includes("Ready")) break;
    }
    clearTimeout(timeout);
    assert(origin, "Build the web application before running the browser check.");
    web.stdout.resume();
    const executablePath = process.env.NOVERA_TEST_CHROME;
    const browser = await chromium.launch(
      executablePath ? { executablePath } : { channel: "chrome" },
    );
    try {
      await run(origin, browser);
    } finally {
      await browser.close();
    }
  } finally {
    clearTimeout(timeout);
    web.kill();
    await exited;
  }
}
