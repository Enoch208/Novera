import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { chromium, type Page } from "playwright-core";
import { recordedHistory } from "./me/history.ts";

const record = recordedHistory();
const [, sale] = record.receipts;
assert(sale);
const shared = "/proof/" + "x".repeat(32);
let published = true;
let available = true;
let checks = 0;

// A fresh production server talks only to this loopback fixture. Deliberately
// give the current balance a different value from the end of the recording.
const api = createServer((req, res) => {
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  if (req.headers.authorization || req.headers.cookie) {
    res.writeHead(403).end("{}");
  } else if (req.url === "/judge") {
    checks++;
    if (!available) {
      res.writeHead(503).end(JSON.stringify({ status: "unavailable" }));
      return;
    }
    const {
      network,
      chainId,
      contract,
      mode,
      endBlock,
      transactions,
      availableUmec,
      heldUmec,
      receipts,
    } = record;
    res.end(
      JSON.stringify({
        network,
        chainId,
        contract,
        mode,
        status: "verified",
        transactions,
        historical: {
          basis: "archive",
          endBlock,
          verifiedTransactions: transactions.length,
          receipts,
          availableUmec,
          heldUmec,
        },
        observed: {
          currentBlock: String(BigInt(endBlock) + 1n),
          currentBalanceEvm: "190000000000",
          checkedAt: new Date().toISOString(),
        },
      }),
    );
  } else if (req.url === shared && published) {
    res.end(
      JSON.stringify({ ...sale, confirmedThrough: record.endBlock, requiredConfirmations: 2 }),
    );
  } else res.writeHead(404).end("{}");
});

async function checkScreen(page: Page, origin: string) {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  const wait = (text: string) => page.getByText(text).first().waitFor();
  const click = (name: string) => page.getByRole("button", { name, exact: true }).first().click();
  async function fits() {
    const overflow = await page.evaluate(async () => {
      const { document, innerWidth } = globalThis as unknown as {
        document: { fonts: { ready: Promise<unknown> }; documentElement: { scrollWidth: number } };
        innerWidth: number;
      };
      await document.fonts.ready;
      return document.documentElement.scrollWidth - innerWidth;
    });
    assert(overflow <= 0, "Horizontal overflow on the mobile receipt or replay");
  }
  await page.goto(origin + "/judge");
  await wait("Step 1 of 6");
  await fits();
  assert.equal(checks, 0);
  assert.equal(await page.locator('li[id^="tx-"]').count(), record.transactions.length);
  await click("Check live on ME");
  await wait("14 transactions verified");
  await wait("Current balance · 19 umec");
  await wait("Contract balance · 40 umec");
  available = false;
  await click("Check again");
  await wait("still available");
  assert.equal(await page.getByText("14 transactions verified").count(), 0);

  await click("Next");
  await wait("Simulated refusal");
  assert.equal(await page.locator('a[href^="#tx-"]').count(), 0);
  await page.keyboard.press("ArrowRight");
  await wait("Return the first order");
  await click("Play");
  await click("Pause");
  for (let step = 4; step <= 6; step++) {
    await click("Next");
    await wait("Step " + String(step) + " of 6");
    await fits();
  }
  await wait("Contract balance · 18 umec");
  await click("Replay");
  await wait("Step 1 of 6");
  await click("Pause");

  for (const receipt of record.receipts) {
    const label = receipt.status === "refunded" ? "View refund" : "View payout";
    await page.getByRole("link", { name: label }).click();
    await wait("Order timeline");
    const rows = page
      .getByRole("list", { name: "Order events in block order" })
      .getByRole("listitem");
    assert.equal(await rows.count(), receipt.timeline.length);
    for (const [index, event] of receipt.timeline.entries()) {
      const row = rows.nth(index);
      await row.locator("summary").click();
      assert.equal(await row.locator("span[title]").getAttribute("title"), event.transaction);
    }
    await fits();
    await page.getByRole("link", { name: "Watch a sale", exact: true }).first().click();
    await wait("Step 1 of 6");
  }
  await page.goto(origin + shared);
  await wait("Sale receipt");
  assert.equal(await page.locator('meta[name="referrer"]').getAttribute("content"), "no-referrer");
  published = false;
  await page.reload();
  await wait("Receipt unavailable");
  assert.equal(await page.getByText("Sale receipt").count(), 0);
  assert.deepEqual(errors, []);
}

api.listen(0, "127.0.0.1");
await once(api, "listening");
try {
  const addr = api.address();
  assert(addr && typeof addr === "object");
  const web = spawn(
    process.execPath,
    ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", "0"],
    {
      cwd: new URL("../../web/", import.meta.url),
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        NEXT_TELEMETRY_DISABLED: "1",
        NOVERA_API_ORIGIN: "http://127.0.0.1:" + String(addr.port),
        NOVERA_SETTLEMENT_ADDRESS: record.contract,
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
    assert(origin, "Build the web application before running the replay check.");
    web.stdout.resume();
    const executablePath = process.env.NOVERA_TEST_CHROME;
    const browser = await chromium.launch(
      executablePath ? { executablePath } : { channel: "chrome" },
    );
    try {
      const page = await browser.newPage({
        viewport: { width: 360, height: 800 },
        reducedMotion: "reduce",
        serviceWorkers: "block",
      });
      page.setDefaultTimeout(12_000);
      await checkScreen(page, origin);
      process.stdout.write(
        JSON.stringify({
          browser: "mobile-emulation",
          network: "fixture",
          receipts: record.receipts.length,
          revocation: true,
          verificationFallback: true,
        }) + "\n",
      );
    } finally {
      await browser.close();
    }
  } finally {
    clearTimeout(timeout);
    web.kill();
    await exited;
  }
} finally {
  api.close();
}
