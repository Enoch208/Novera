import { comparisonResult } from "@novera/protocol";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { hexToString, type Hex } from "viem";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const p = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const wallet = () => privateKeyToAccount(generatePrivateKey());
  let account = wallet();
  await p.exposeFunction(
    "compareProvider",
    async ({ method, params }: { method: string; params: Hex[] }) => {
      if (method === "eth_chainId") return "0x190";
      if (method === "eth_accounts" || method === "eth_requestAccounts") return [account.address];
      if (method === "personal_sign") {
        const message = hexToString(params[0] ?? "0x");
        assert.match(message, /^Compare my ME Hub testnet identity/);
        assert.equal(params[1], account.address);
        return account.signMessage({ message });
      }
      throw Error("Unapproved method");
    },
  );
  await p.addInitScript(() =>
    Object.defineProperty(globalThis, "ethereum", {
      value: { request: (globalThis as unknown as { compareProvider: unknown }).compareProvider },
    }),
  );
  const origin = process.env.WEB_ORIGIN ?? "http://localhost:3040";
  await p.goto(origin + "/earn/identity");
  await p.getByRole("checkbox").click();
  await p.getByText("Sign with wallet A", { exact: true }).click();
  const second = p.getByText("Sign with B and compare", { exact: true });
  await second.click();
  await p.getByText(/Wallet A is still selected/).waitFor();
  account = wallet();
  const response = p.waitForResponse((r) => r.url().endsWith("/identity/compare"));
  await second.click();
  const result = comparisonResult.parse(await (await response).json());
  assert.deepEqual(Object.keys(result).sort(), ["checkedAt", "first", "relation", "second"]);
  assert.equal(result.relation, "unverified");
  await p.getByText("Check inconclusive").waitFor();
  process.stdout.write(JSON.stringify(result) + "\n");
} finally {
  await browser.close();
}
