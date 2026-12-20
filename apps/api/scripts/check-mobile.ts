import { chromium } from "playwright-core";
import { writeFile } from "node:fs/promises";
const url = new URL(process.env.WEB_ORIGIN ?? "http://localhost:3040");
const code = process.env.NOVERA_TEST_REFERRAL;
if (!code || !/^[a-zA-Z0-9_-]{32}$/.test(code))
  throw Error("Set NOVERA_TEST_REFERRAL to a valid referral code.");
const browser = await chromium.launch({ channel: "chrome" });
const summary = [];
try {
  for (const route of ["judge", "r"]) {
    const samples: { lcpMs: number; cls: number; firstByteMs: number }[] = [];
    for (let i = 0; i < 3; i++) {
      const context = await browser.newContext({
        isMobile: true,
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        hasTouch: true,
      });
      try {
        const p = await context.newPage();
        const cdp = await context.newCDPSession(p);
        await cdp.send("Network.enable");
        await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
        await cdp.send("Network.emulateNetworkConditions", {
          offline: false,
          latency: 100,
          downloadThroughput: 500000,
          uploadThroughput: 125000,
          connectionType: "cellular4g",
        });
        await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
        await p.addInitScript(() => {
          const vitals = { lcp: 0, cls: 0, last: 0, start: 0, window: 0 };
          Object.assign(globalThis, { vitals });
          type Entry = { startTime: number; hadRecentInput: boolean; value: number };
          const { PerformanceObserver } = globalThis as unknown as {
            PerformanceObserver: new (callback: (list: { getEntries(): Entry[] }) => void) => {
              observe(options: { type: string; buffered: boolean }): void;
            };
          };
          new PerformanceObserver((list) => {
            for (const item of list.getEntries()) vitals.lcp = item.startTime;
          }).observe({ type: "largest-contentful-paint", buffered: true });
          new PerformanceObserver((list) => {
            for (const item of list.getEntries()) {
              const entry = item;
              if (entry.hadRecentInput) continue;
              if (entry.startTime - vitals.last >= 1000 || entry.startTime - vitals.start >= 5000) {
                vitals.window = 0;
                vitals.start = entry.startTime;
              }
              vitals.last = entry.startTime;
              vitals.window += entry.value;
              vitals.cls = Math.max(vitals.cls, vitals.window);
            }
          }).observe({ type: "layout-shift", buffered: true });
        });
        const response = await p.goto(url.origin + (route === "judge" ? "/judge" : "/r/" + code), {
          waitUntil: "load",
          timeout: 75000,
        });
        if (!response?.ok()) throw Error("Page unavailable");
        await p
          .getByText(
            route === "judge" ? /Would you pay for this buyer twice/i : /Review your order/i,
          )
          .first()
          .waitFor({ timeout: 30000 });
        await p.waitForTimeout(4500);
        const sample = await p.evaluate(() => {
          const { lcp, cls } = (globalThis as unknown as { vitals: { lcp: number; cls: number } })
            .vitals;
          const t = (
            globalThis as unknown as {
              performance: { getEntriesByType(name: string): [{ responseStart: number }] };
            }
          ).performance.getEntriesByType("navigation")[0].responseStart;
          return {
            lcpMs: Math.round(lcp),
            cls: Number(cls.toFixed(4)),
            firstByteMs: Math.round(t),
          };
        });
        if (!sample.lcpMs) throw Error("No LCP captured");
        samples.push(sample);
      } finally {
        await context.close();
      }
    }
    const median = (key: keyof (typeof samples)[number]) => {
      const value = samples.map((r) => r[key]).sort((a, b) => a - b)[1];
      if (value === undefined) throw Error("Missing mobile measurements");
      return value;
    };
    const lcpMs = median("lcpMs"),
      cls = median("cls");
    summary.push({
      route,
      samples,
      median: { lcpMs, cls, firstByteMs: median("firstByteMs") },
      withinBudget: lcpMs <= 2500 && cls <= 0.1,
    });
  }
  const report = {
    chrome: browser.version(),
    origin: url.origin,
    time: new Date().toISOString(),
    cpu: 4,
    latencyMs: 100,
    downloadMbps: 4,
    uploadMbps: 1,
    summary,
  };
  const result = JSON.stringify(report, null, 2) + "\n";
  if (process.env.NOVERA_MOBILE_REPORT)
    await writeFile(process.env.NOVERA_MOBILE_REPORT, result, { flag: "wx" });
  process.stdout.write(result);
  if (summary.some((s) => !s.withinBudget)) process.exitCode = 1;
} catch (e) {
  process.stderr.write(
    "Mobile measurement failed. Check the offer, origin and local Chrome installation. " +
      (e instanceof Error ? e.name : "") +
      "\n",
  );
  process.exitCode = 2;
} finally {
  await browser.close();
}
