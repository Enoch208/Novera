import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { serve } from "@hono/node-server";
import {
  eligibilityMode,
  evmUnitsPerUmec,
  metaEarthTestnetId,
  checkoutAbi,
} from "@novera/protocol";
import {
  createTestClient,
  decodeFunctionData,
  defineChain,
  getAddress,
  hexToString,
  http,
  isHex,
  keccak256,
  publicActions,
  toHex,
  walletActions,
  type Abi,
  type Hex,
} from "viem";
import { foundry } from "viem/chains";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { z } from "zod";
import { keeperDeployment, runKeeper } from "./me/finalization.ts";
import { withAnvil } from "../../../scripts/anvil.ts";
import { createApi } from "../src/app.ts";
import { createCheckout } from "../src/checkout/service.ts";
import { settlementReader } from "../src/checkout/chain.ts";
import { identityPolicy } from "../src/identity/policy.ts";
import { reconcile } from "../src/ledger/sync.ts";
import { withProductionWeb } from "./browser/production.ts";

const artifact = new URL(
  "../../../packages/contracts/out/NoveraSettlement.sol/NoveraSettlement.json",
  import.meta.url,
);
const { abi, bytecode } = JSON.parse(await readFile(artifact, "utf8")) as {
  abi: Abi;
  bytecode: { object: Hex };
};
const chain = defineChain({ ...foundry, id: metaEarthTestnetId });
const account = () => privateKeyToAccount(generatePrivateKey());
const call = z.object({ method: z.string(), params: z.array(z.unknown()).optional() });
const tx = z.object({
  to: z.string(),
  from: z.string(),
  value: z.string(),
  chainId: z.string(),
  data: z.string().refine(isHex),
});
type Bridge = { requestFixture: (input: unknown) => Promise<unknown> };

for (const [mode, scenario, width] of [
  ["meId", "keeper", 390],
  ["wallet", "cancel", 390],
  ["meId", "finalize", 360],
  ["wallet", "refund", 1440],
  ["wallet", "expire", 768],
] as const) {
  const kept = scenario === "finalize" || scenario === "keeper";
  const exercise = async (port: number) => {
    const transport = http("http://127.0.0.1:" + String(port), { retryCount: 0 });
    const rpc = createTestClient({
      mode: "anvil",
      chain,
      transport,
      cacheTime: 0,
      pollingInterval: 50,
    })
      .extend(publicActions)
      .extend(walletActions);
    const signer = account(),
      seller = account(),
      source = account(),
      buyer = account();
    for (const address of [seller.address, source.address, buyer.address])
      await rpc.setBalance({ address, value: 10n ** 20n });
    const policy = eligibilityMode[mode];
    const deploy = await rpc.deployContract({
      account: seller,
      abi,
      bytecode: bytecode.object,
      args: [signer.address, policy],
    });
    const { contractAddress, blockNumber } = await rpc.waitForTransactionReceipt({
      hash: deploy,
      timeout: 10000,
    });
    assert(contractAddress);
    const address = getAddress(contractAddress);
    const code = await rpc.getCode({ address });
    assert(code);
    const pin = {
      checkpoint: (await rpc.getBlock({ blockNumber: 1n })).hash,
      codeHash: keccak256(code),
    };
    let app: ReturnType<typeof createApi> | undefined;
    const server = serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request, env) => app?.fetch(request, env) ?? new Response(null, { status: 503 }),
    });
    await once(server, "listening");
    try {
      const endpoint = server.address();
      assert(endpoint && typeof endpoint === "object");
      await withProductionWeb(endpoint.port, address, async (origin, browser) => {
        const identity = identityPolicy(address, generatePrivateKey(), (wallet) =>
          Promise.resolve({ status: "linked", did: "fixture-" + wallet }),
        );
        const checkout = createCheckout({
          address,
          signer,
          transport,
          path: ":memory:",
          webOrigin: origin,
          quantum: evmUnitsPerUmec,
          confirmations: 2,
          ledger: () =>
            reconcile({
              pin: {
                contract: address,
                signer: signer.address,
                codeHash: pin.codeHash,
                deployment: deploy,
                deploymentBlock: String(blockNumber),
              },
              transport,
              path: ":memory:",
              confirmations: 2,
              expectedMode: policy,
            }),
          read: settlementReader(transport, address, signer.address, policy, pin),
          ...(mode === "meId" ? { identity } : {}),
        });
        app = createApi(origin, checkout, () => Promise.resolve("linked"));
        try {
          const errors: string[] = [];
          async function participant(wallet: PrivateKeyAccount, withWallet = true) {
            const page = await browser.newPage({
              viewport: { width, height: width === 1440 ? 940 : 844 },
              isMobile: width < 768,
              hasTouch: width < 768,
              reducedMotion: "reduce",
              serviceWorkers: "block",
              permissions: ["clipboard-read", "clipboard-write"],
            });
            await page.route("**/*", (route) =>
              new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
            );
            page.on("pageerror", (e) => errors.push(e.message));
            page.setDefaultTimeout(15000);
            if (scenario === "expire" && wallet === buyer) await page.clock.install();
            let connected = false;
            let approval:
              | "deny"
              | "fund"
              | "pay"
              | "confirmPickup"
              | "finalize"
              | "refund"
              | "cancel"
              | "expirePickup"
              | "withdraw"
              | "close"
              | "reclaimAvailable"
              | undefined;
            let prompts = 0;
            // Only the disposable account assigned to this context may authorize
            // an exact call to this local deployment. No secrets enter Chrome.
            await page.exposeFunction("requestFixture", async (input: unknown) => {
              const { method, params = [] } = call.parse(input);
              if (method === "eth_chainId") return toHex(chain.id);
              if (method === "eth_accounts") return connected ? [wallet.address] : [];
              if (method === "eth_requestAccounts") {
                connected = true;
                return [wallet.address];
              }
              if (method === "personal_sign") {
                assert(connected && isHex(params[0]) && params[1] === wallet.address);
                const message = hexToString(params[0]);
                assert(message.includes("URI: " + origin) && message.includes("Chain ID: 400"));
                return wallet.signMessage({ message });
              }
              if (method !== "eth_sendTransaction") return null;
              prompts++;
              const decision = approval;
              approval = undefined;
              if (decision === "deny") return { rejected: true };
              assert(connected && decision);
              const value = tx.parse(params[0]);
              assert.equal(value.to, address);
              assert.equal(value.from, wallet.address);
              assert.equal(value.chainId, toHex(chain.id));
              assert.equal(
                BigInt(value.value),
                (decision === "fund" ? 10n : decision === "pay" ? 20n : 0n) * evmUnitsPerUmec,
              );
              const decoded = decodeFunctionData({ abi: checkoutAbi, data: value.data });
              assert.equal(decoded.functionName, decision === "fund" ? "createCampaign" : decision);
              const hash = await rpc.sendTransaction({
                account: wallet,
                to: address,
                data: value.data,
                value: BigInt(value.value),
                gas: 650000n,
              });
              const receipt = await rpc.waitForTransactionReceipt({ hash, timeout: 10000 });
              assert.equal(receipt.status, "success");
              if (decision !== "pay") await rpc.mine({ blocks: 1 });
              return hash;
            });
            if (withWallet)
              await page.addInitScript(() => {
                const bridge = globalThis as unknown as Bridge;
                Object.defineProperty(globalThis, "ethereum", {
                  value: {
                    on: () => undefined,
                    removeListener: () => undefined,
                    request: async (input: unknown) => {
                      const result = await bridge.requestFixture(input);
                      if (result && typeof result === "object" && "rejected" in result)
                        throw Object.assign(Error("Declined"), { code: 4001 });
                      return result;
                    },
                  },
                });
              });
            const wait = (label: string) =>
              page.getByText(label, { exact: false }).first().waitFor();
            const click = async (label: string) => {
              await page.getByRole("button", { name: label, exact: true }).click();
            };
            const consent = async () => {
              if (mode === "meId") await page.getByRole("checkbox").click();
            };
            const copy = async (label: string) => {
              await click(label);
              return page.evaluate<string>("navigator.clipboard.readText()");
            };
            return {
              page,
              click,
              wait,
              consent,
              copy,
              approve: (value: typeof approval) => {
                approval = value;
              },
              count: () => prompts,
              connected: () => connected,
            };
          }
          const shop = await participant(seller),
            referrer = await participant(source),
            customer = await participant(buyer);
          await shop.page.goto(origin + "/merchant/new");
          await shop.page
            .locator('input[name="holdSeconds"]')
            .fill(scenario === "refund" ? "60" : "5");
          if (scenario === "expire")
            await shop.page.locator('input[name="pickupMinutes"]').fill("1");
          await shop.click("Review funding");
          await shop.consent();
          await shop.click("Connect and review fees");
          await shop.wait("Ready to fund");
          assert.equal(shop.count(), 0);
          shop.approve("fund");
          await shop.click("Fund offer · 10 umec");
          await shop.wait("Funding confirmed");
          const invite = await shop.copy("Copy invitation");
          assert(invite.startsWith(origin + "/offers/"));
          await shop.page.reload();
          await shop.wait("Previous offer");
          await shop.click("Check status");
          await shop.wait("Funding confirmed");
          assert.equal(await shop.copy("Copy invitation"), invite);
          async function checkPreview(view: typeof referrer, invitation: boolean) {
            const metadata = async (name: string) =>
              view.page
                .locator('meta[property="og:' + name + '"]')
                .first()
                .getAttribute("content");
            const title = await metadata("title");
            assert.equal(
              title,
              (invitation ? "Recommend " : "") + "Jollof & grilled chicken · 20 umec · Novera",
            );
            const description = await metadata("description");
            assert(
              description &&
                description.includes("2 umec") &&
                description.includes("ME Hub testnet"),
            );
            assert.equal(await metadata("image"), origin + "/demo/products/jollof.webp");
            for (const privateText of [
              "Campus Kitchen",
              seller.address,
              buyer.address,
              source.address,
            ]) {
              assert(!(title + description).toLowerCase().includes(privateText.toLowerCase()));
            }
            assert(!view.connected());
          }
          await referrer.page.goto(invite);
          await referrer.wait("Recommend an offer");
          await checkPreview(referrer, true);
          await referrer.consent();
          await referrer.click("Get my link");
          await referrer.wait("Your recommendation link");
          const url = await referrer.copy("Copy buyer link");
          assert(url.startsWith(origin + "/r/"));
          const qr = await referrer.page.request.get(url + "/qr.png");
          assert.equal(qr.status(), 200);
          assert.equal(qr.headers()["content-type"], "image/png");
          assert.equal((await qr.body()).subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
          const returning = await participant(source);
          await returning.page.goto(origin + "/earn/rewards");
          await returning.click("Connect wallet");
          const saved = returning.page
            .locator("main summary")
            .filter({ hasText: "Jollof & grilled chicken" });
          await saved.click();
          await returning.wait("2 umec reward · 5 slots left");
          assert.equal(await returning.copy("Copy buyer link"), url);
          const whatsapp = await returning.page
            .getByRole("link", { name: "Share on WhatsApp" })
            .getAttribute("href");
          assert(whatsapp && new URL(whatsapp).searchParams.get("text")?.endsWith(" " + url));
          assert.equal(
            await returning.page.getByRole("link", { name: "Download QR" }).getAttribute("href"),
            url + "/qr.png",
          );
          await returning.page.getByText("Open a shop invitation", { exact: true }).click();
          const invitation = returning.page.getByLabel("Invitation link", { exact: true });
          await invitation.fill(url);
          await returning.click("Review offer");
          await returning.wait("Buyer links won’t work here");
          assert.equal(returning.page.url(), origin + "/earn/rewards");
          await invitation.fill(invite);
          await returning.click("Review offer");
          await returning.wait("Recommend an offer");
          assert.equal(returning.page.url(), invite);
          assert.equal(returning.count(), 0);
          if (scenario === "cancel") {
            const external = await participant(buyer, false);
            await external.page.goto(url + "?campaign=extra#tracking");
            await external.click("Check eligibility");
            await external.wait("Open in your wallet browser");
            assert.equal(await external.copy("Copy page link"), url);
            assert.equal(external.count(), 0);
            assert(!external.connected());
          }
          async function checkRepeat(link: string, expected: string) {
            const repeat = await participant(buyer);
            await repeat.page.goto(link);
            await repeat.consent();
            await repeat.click("Check eligibility");
            await repeat.wait(expected);
            await repeat.wait("No new payment was requested");
            assert.equal(
              await repeat.page.getByRole("button", { name: /^(Pay |Check eligibility)/ }).count(),
              0,
            );
            assert.equal(await repeat.page.locator("main a[href^='/orders/']").count(), 0);
            await repeat.page.getByRole("link", { name: "View your orders", exact: true }).click();
            await repeat.page.waitForURL(origin + "/orders");
            await repeat.page.locator("main a[href^='/orders/']").first().waitFor();
            assert.equal(repeat.page.url(), origin + "/orders");
            assert.equal(repeat.count(), 0);
          }
          if (scenario === "refund") {
            const visitor = account();
            await rpc.setBalance({ address: visitor.address, value: 10n ** 20n });
            const browsing = await participant(visitor);
            await browsing.page.goto(url);
            await browsing.page.getByText("Network and privacy", { exact: true }).click();
            await browsing.page.getByRole("checkbox", { name: /Share checkout activity/ }).click();
            const activity: string[] = [];
            browsing.page.on("request", (r) => {
              if (r.url().endsWith("/activity"))
                activity.push(z.object({ event: z.string() }).parse(r.postDataJSON()).event);
            });
            const observed = browsing.page.waitForResponse(
              (r) => r.url().endsWith("/activity") && r.ok(),
            );
            await browsing.click("Check eligibility");
            await browsing.wait("Eligible");
            await observed;
            assert.deepEqual(activity, ["open"]);
            assert.equal(browsing.count(), 0);
            await browsing.page.close();
          }
          await customer.page.goto(url);
          await customer.wait("Review your order");
          await checkPreview(customer, false);
          await customer.consent();
          if (scenario === "refund") {
            await customer.page.getByText("Network and privacy", { exact: true }).click();
            const analytics = customer.page.getByRole("checkbox", {
              name: /Share checkout activity/,
            });
            assert(!(await analytics.isChecked()));
            await analytics.click();
          }
          await customer.click("Check eligibility");
          await customer.wait("Eligible");
          assert.equal(customer.count(), 0);
          customer.approve("deny");
          await customer.click("Pay 20 umec");
          await customer.wait("declined");
          assert.equal(await rpc.getTransactionCount({ address: buyer.address }), 0);
          customer.approve("pay");
          await customer.click("Pay 20 umec");
          await customer.wait("Payment awaiting confirmation");
          await customer.page.reload();
          await customer.wait("Check status");
          // Reconnect from another browser with no original tab, session or referral code.
          const recovery = await participant(buyer);
          if (scenario === "cancel") {
            await recovery.page.route(
              "**/me/dashboard/buyer",
              async (route) => {
                await route.fulfill({
                  status: 503,
                  json: { error: "CHAIN_UNAVAILABLE", stale: true, lastSyncedBlock: "3" },
                });
              },
              { times: 1 },
            );
          }
          await recovery.page.goto(origin + "/orders");
          await recovery.click("Connect wallet");
          if (scenario === "cancel") await recovery.wait("last verified block was 3");
          await recovery.page.getByText("Find a payment", { exact: true }).click();
          await recovery.click("Check status");
          await recovery.wait("Waiting for confirmations");
          assert.equal(await recovery.page.getByRole("link", { name: "View order" }).count(), 0);
          await rpc.mine({ blocks: 1 });
          await recovery.click("Check status");
          await recovery.wait("Payment confirmed · Checked at block");
          assert.match(await recovery.copy("Copy transaction hash"), /^0x[0-9a-fA-F]{64}$/);
          await recovery.page.getByRole("link", { name: "View order", exact: true }).click();
          await recovery.wait("Payment details");
          const pendingHistory = recovery.page.getByText("Transaction history", { exact: true });
          if (scenario === "cancel") {
            await recovery.page.route(
              "**/orders/*/history",
              async (route) => {
                await route.fulfill({ status: 503, json: { error: "CHAIN_UNAVAILABLE" } });
              },
              { times: 1 },
            );
          }
          await pendingHistory.click();
          if (scenario === "cancel") {
            await recovery.wait("We couldn’t match");
            assert.match(await recovery.copy("Copy Payment transaction"), /^0x[0-9a-fA-F]{64}$/);
            await recovery.click("Retry history");
          }
          await recovery.wait("Verified through block");
          const verified = "Verified order history";
          assert.equal(
            await recovery.page.getByRole("list", { name: verified }).locator("li").count(),
            1,
          );
          await pendingHistory.click();
          assert.equal(recovery.count(), 0);
          await customer.click("Check status");
          await customer.wait("Payment confirmed");
          assert.equal(await rpc.getTransactionCount({ address: buyer.address }), 1);
          assert.equal(await rpc.getBalance({ address }), 30n * evmUnitsPerUmec);
          assert.equal(shop.count(), 1);
          assert.equal(referrer.count(), 0);
          assert.equal(customer.count(), 2);
          const operator = await participant(seller);
          await operator.page.goto(origin + "/merchant");
          await operator.click("Connect wallet");
          await operator.wait("Awaiting pickup");
          const deposits = operator.page.getByText("Check past deposits", { exact: true });
          await deposits.click();
          await operator.click("Check status");
          await operator.wait("Deposit confirmed · Checked at block");
          assert.equal(operator.count(), 0);
          await deposits.click();
          await operator.page.getByText("Campaign report", { exact: true }).click();
          await operator.wait("0 of 1 paid");
          const rate = operator.page
            .locator("dt")
            .filter({ hasText: "Sales per reward unit" })
            .locator("..")
            .locator("dd");
          assert.equal(await rate.innerText(), "—");
          await operator.page.getByText("Activity and withdrawals", { exact: true }).click();
          const download = operator.page.waitForEvent("download");
          await operator.click("Download CSV");
          const csv = await readFile(await (await download).path(), "utf8");
          assert(
            ![buyer.address, source.address, seller.address, "Campus Kitchen"].some((value) =>
              csv.toLowerCase().includes(value.toLowerCase()),
            ),
          );
          const row = csv.trim().split("\n").at(-1)?.split(",");
          const visits = scenario === "refund" ? "2" : "0";
          const starts = scenario === "refund" ? "1" : "0";
          assert.deepEqual(row?.slice(9, 12), [visits, starts, "1"]);
          await operator.wait(starts + " of " + visits + " visits");
          await operator.page.getByRole("link", { name: "Manage offer", exact: true }).click();
          await operator.wait("Reserved rewards stay with open orders.");
          const terms = operator.page.getByText("Offer terms", { exact: true });
          await terms.click();
          await operator.wait("Reward per kept order");
          const offerTerms = terms.locator("..");
          for (const expected of [
            "20 umec",
            "2 umec",
            scenario === "expire" ? "1 minute" : "15 minutes",
            scenario === "refund" ? "1 minute" : "5 seconds",
            "Campus Kitchen",
          ]) {
            assert((await offerTerms.innerText()).includes(expected), expected);
          }
          await operator.page.getByText("Funding transaction", { exact: true }).click();
          assert.equal(await offerTerms.getByText("Offer deadline").isVisible(), false);
          assert.match(await operator.copy("Copy funding transaction"), /^0x[0-9a-fA-F]{64}$/);
          await operator.page.locator("main a[href='/merchant']").click();
          await operator.wait("Awaiting pickup");
          await operator.page.locator("main a[href^='/orders/']").first().click();
          assert(!csv.includes(operator.page.url().split("/").at(-1) ?? ""));
          await operator.page
            .locator('a[aria-current="page"][href="/merchant"]:visible')
            .first()
            .waitFor();
          await operator.click("Mark ready for pickup");
          await operator.wait("Ready for pickup");
          assert.equal(operator.count(), 0);
          assert.equal(
            await operator.page.getByRole("button", { name: "Confirm pickup" }).count(),
            0,
          );
          await customer.click("Refresh order");
          await customer.wait("Ready for pickup");
          if (scenario === "keeper" || scenario === "cancel")
            await checkRepeat(url, "A previous order is still open");
          await shop.click("Review budget");
          await shop.wait("Reserved");
          const balance = async (label: string, expected: string) => {
            const row = shop.page.locator("dl > div").filter({ hasText: label });
            assert.equal(await row.locator("dd").innerText(), expected + " umec");
          };
          await balance("Available", "8");
          await balance("Reserved", "2");
          async function closeAndWithdraw(amount: "8" | "10") {
            await shop.click("Close offer");
            await shop.wait("Approve closure");
            assert.equal(shop.count(), 1);
            shop.approve("close");
            await shop.click("Approve closure");
            await shop.wait("Offer closed");
            await shop.click("Reclaim " + amount + " umec");
            await shop.wait("Approve reclaim");
            shop.approve("reclaimAvailable");
            await shop.click("Approve reclaim");
            await shop.wait("Reclaimed budget");
            await balance("Reclaimed", amount);
            await balance("Reserved", amount === "8" ? "2" : "0");
            await shop.click("Withdraw " + amount + " umec");
            await shop.wait("Approve withdrawal");
            shop.approve("withdraw");
            await shop.click("Approve withdrawal");
            await shop.page.getByText("Withdrawal history (1)", { exact: true }).click();
            assert.match(await shop.copy("Copy withdrawal"), /^0x[0-9a-fA-F]{64}$/);
            assert.equal(
              await rpc.getBalance({ address }),
              (amount === "8" ? 22n : 0n) * evmUnitsPerUmec,
            );
          }
          if (scenario !== "cancel") await closeAndWithdraw("8");
          if (scenario === "refund") {
            await customer.page.getByRole("link", { name: "View order", exact: true }).click();
            await customer.click("Confirm pickup");
            await customer.wait("I received my item");
            customer.approve("confirmPickup");
            await customer.click("I received my item");
            await customer.wait("Pickup confirmed");
            await operator.click("Refresh order");
            await operator.click("Refund buyer");
            await operator.wait("Approve full refund");
            assert.equal(operator.count(), 0);
            operator.approve("refund");
            await operator.click("Approve full refund");
            await operator.wait("Refunded");
            await customer.click("Refresh order");
            await customer.click("Withdraw refund");
            await customer.wait("Approve withdrawal");
            customer.approve("withdraw");
            await customer.click("Approve withdrawal");
            await customer.wait("Withdrawn");
            assert.equal(await rpc.getBalance({ address }), 2n * evmUnitsPerUmec);
          } else if (scenario === "cancel" || scenario === "expire") {
            if (scenario === "expire") {
              await recovery.click("Confirm pickup");
              await recovery.wait("I received my item");
              for (const view of [recovery, customer]) {
                await view.page.clock.fastForward(61000);
                await view.wait("Refresh the order to check the deadline");
                assert.equal(
                  await view.page
                    .getByRole("button", {
                      name: /^(I received my item|Confirm pickup|Cancel order|Release missed pickup)$/,
                    })
                    .count(),
                  0,
                );
              }
              await rpc.increaseTime({ seconds: 61 });
              await rpc.mine({ blocks: 2 });
              await operator.click("Refresh order");
              await operator.click("Release missed pickup");
              await operator.wait("Only the buyer can withdraw");
              assert.equal(operator.count(), 0);
              await operator.click("Back");
              await customer.click("Refresh order");
              await customer.wait("Pickup ended");
              assert.equal(
                await customer.page.getByText("Ready for pickup", { exact: true }).count(),
                0,
              );
              await customer.click("Release missed pickup");
              await customer.wait("Approve release");
              assert.equal(customer.count(), 2);
              customer.approve("expirePickup");
              await customer.click("Approve release");
              await customer.wait("Pickup expired");
            } else {
              await customer.click("Cancel order");
              await customer.wait("Approve cancellation");
              assert.equal(customer.count(), 2);
              customer.approve("cancel");
              await customer.click("Approve cancellation");
            }
            await customer.wait("Refund credit");
            assert.equal(
              await rpc.getBalance({ address }),
              (scenario === "cancel" ? 30n : 22n) * evmUnitsPerUmec,
            );
            await customer.click("Withdraw refund");
            await customer.wait("Approve withdrawal");
            customer.approve("withdraw");
            await customer.click("Approve withdrawal");
            await customer.wait("Refund withdrawn");
            assert.equal(
              await rpc.getBalance({ address }),
              (scenario === "cancel" ? 10n : 2n) * evmUnitsPerUmec,
            );
          } else {
            await customer.click("Confirm pickup");
            await customer.wait("I received my item");
            assert.equal(customer.count(), 2);
            customer.approve("confirmPickup");
            await customer.click("I received my item");
            await customer.wait("Pickup confirmed");
            if (scenario === "keeper") {
              await operator.click("Refresh order");
              await operator.wait("This page checks for updates");
            }
            await rpc.increaseTime({ seconds: 6 });
            await rpc.mine({ blocks: 2 });
            if (scenario === "keeper") {
              const keeper = account();
              await rpc.setBalance({ address: keeper.address, value: 10n ** 20n });
              const result = await runKeeper({
                target: keeperDeployment({
                  NOVERA_SETTLEMENT_ADDRESS: address,
                  NOVERA_PERMIT_SIGNER_ADDRESS: signer.address,
                  NOVERA_DEPLOYMENT_TX: deploy,
                  NOVERA_DEPLOYMENT_BLOCK: String(blockNumber),
                  NOVERA_RUNTIME_CODE_HASH: pin.codeHash,
                  NOVERA_ELIGIBILITY_MODE: mode,
                }),
                transport,
                checkpoint: pin.checkpoint,
                account: keeper,
                maxGasPrice: 10n ** 11n,
                ledgerPath: ":memory:",
                journalPath: ":memory:",
              });
              assert("sent" in result && result.sent === 1 && result.mode === mode);
              await rpc.mine({ blocks: 1 });
              await operator.page.getByRole("button", { name: "Withdraw proceeds" }).waitFor();
              assert.equal(operator.count(), 0);
              assert.equal(await rpc.getTransactionCount({ address: keeper.address }), 1);
            } else {
              await customer.click("Refresh order");
              await customer.click("Finalize order");
              await customer.wait("Approve settlement");
              customer.approve("finalize");
              await customer.click("Approve settlement");
            }
            await customer.wait("Sale finalized");
          }
          await shop.click("Refresh budget");
          if (scenario === "cancel") {
            await shop.wait("10 umec available");
            await balance("Available", "10");
            await balance("Reserved", "0");
            const previous = await customer.page
              .getByRole("link", { name: "View order", exact: true })
              .getAttribute("href");
            assert(previous && origin + previous === operator.page.url());
            await customer.click("Review offer again");
            await customer.wait("5 rewards left");
            assert.equal(customer.page.url(), url);
            await customer.click("Check eligibility");
            await customer.wait("Eligible");
            assert.equal(customer.count(), 4);
            await customer.page.goto(origin + previous);
            await customer.click("Connect wallet");
            await closeAndWithdraw("10");
          } else if (mode === "wallet") await shop.wait("Reclaim 2 umec");
          else await shop.wait("Sale proceeds");
          await balance("Reserved", "0");
          await balance("Available", mode === "wallet" && scenario !== "cancel" ? "2" : "0");
          await balance("Earned by referrers", mode === "wallet" ? "0" : "2");
          if (scenario !== "refund" && scenario !== "cancel")
            await customer.page.getByRole("link", { name: "View order", exact: true }).click();
          await customer.wait("Share receipt");
          const history = customer.page.getByText("Transaction history", { exact: true });
          await history.click();
          await customer.wait("Verified through block");
          const events = customer.page.getByRole("list", { name: verified }).locator("li");
          assert.equal(await events.count(), scenario === "refund" ? 4 : 3);
          assert.match(await customer.copy("Copy Settlement transaction"), /^0x[0-9a-fA-F]{64}$/);
          await history.click();
          assert.equal(customer.page.url(), operator.page.url());
          assert(
            await customer.page.getByRole("button", { name: "Create receipt link" }).isDisabled(),
          );
          await customer.page.getByRole("checkbox").click();
          await customer.click("Create receipt link");
          await customer.wait("Shared receipt");
          const shared = await customer.copy("Copy receipt link");
          assert(shared.startsWith(origin + "/proof/"));
          const visitor = await participant(account());
          await visitor.page.goto(shared);
          await visitor.wait("Order timeline");
          assert(!visitor.connected());
          await customer.page.reload();
          await customer.click("Connect wallet");
          await customer.wait("Shared receipt");
          assert.equal(await customer.copy("Copy receipt link"), shared);
          await customer.click("Revoke link");
          await customer.wait("Share receipt");
          await visitor.page.reload();
          await visitor.wait("unavailable");
          assert(!visitor.connected());
          await referrer.page.getByRole("link", { name: "My rewards", exact: true }).click();
          await referrer.wait("Referred orders");
          await referrer.page
            .locator("main summary")
            .filter({ hasText: "Jollof & grilled chicken" })
            .click();
          await referrer.wait("This offer has ended.");
          assert.equal(
            await referrer.page.getByRole("button", { name: "Copy buyer link" }).count(),
            0,
          );
          assert.equal(
            await referrer.page.getByRole("link", { name: "Share on WhatsApp" }).count(),
            0,
          );
          await referrer.page.locator("main a[href^='/orders/']").first().click();
          await referrer.wait("Payment details");
          await referrer.page
            .locator('a[aria-current="page"][href="/earn/rewards"]:visible')
            .first()
            .waitFor();
          assert.equal(
            await referrer.page.getByRole("button", { name: "Create receipt link" }).count(),
            0,
          );
          if (mode === "meId") {
            await referrer.click("Withdraw reward");
            await referrer.wait("Approve withdrawal");
            referrer.approve("withdraw");
            await referrer.click("Approve withdrawal");
            await referrer.wait("Withdrawn");
            assert.equal(referrer.count(), 1);
            assert.equal(await rpc.getBalance({ address }), 20n * evmUnitsPerUmec);
          }
          await operator.page.locator("main a[href='/merchant']").first().click();
          await operator.page.getByText("Campaign report", { exact: true }).click();
          await operator.wait(kept ? "1 of 1 paid" : "0 of 1 paid");
          assert.equal(await rate.innerText(), kept ? "10×" : "—");
          await operator.page.getByText("Activity and withdrawals", { exact: true }).click();
          const metric = (label: string) =>
            operator.page.getByText(label, { exact: true }).locator("..").locator("dd").innerText();
          assert.equal(await metric("Rewards withdrawn"), kept ? "1" : "0");
          assert.equal(await metric("Refunds withdrawn"), kept ? "0" : "1");
          assert.equal(await metric("Reward per kept order"), kept ? "2 umec" : "—");
          if (kept) {
            assert.equal(await metric("Sales withdrawn"), "0");
            await operator.wait("Proceeds available");
            await operator.page.locator("main a[href^='/orders/']").first().click();
            await operator.click("Withdraw proceeds");
            await operator.wait("Approve withdrawal");
            operator.approve("withdraw");
            await operator.click("Approve withdrawal");
            await operator.page.getByText("Withdrawn", { exact: true }).nth(1).waitFor();
            await operator.page.getByText("Transaction history", { exact: true }).click();
            await operator.wait("Verified through block");
            const timeline = operator.page.getByRole("list", { name: verified });
            assert.equal(await timeline.locator("li").count(), 5);
            await timeline.getByText("Shop proceeds withdrawn").waitFor();
            await timeline.getByText("Referral reward withdrawn").waitFor();
            assert.equal(operator.count(), 1);
            assert.equal(await rpc.getBalance({ address }), 0n);
            await operator.page.locator("main a[href='/merchant']").first().click();
            await operator.wait("Proceeds withdrawn");
            await operator.page.getByText("Campaign report", { exact: true }).click();
            await operator.page.getByText("Activity and withdrawals", { exact: true }).click();
            assert.equal(await metric("Sales withdrawn"), "1");
          } else {
            await recovery.page.locator("main a[href='/orders']").first().click();
            await recovery.wait("Refund withdrawn");
            assert.equal(recovery.count(), 0);
          }
          await operator.page.getByRole("button", { name: /^Sign out/ }).click();
          await operator.wait("Connect your wallet");
          assert.equal(await operator.page.getByText("Payment details").count(), 0);
          assert.equal(shop.count(), 4);
          assert.equal(customer.count(), scenario === "keeper" ? 3 : 4);
          assert.equal(
            await rpc.getTransactionCount({ address: buyer.address }),
            scenario === "keeper" ? 2 : 3,
          );
          if (scenario === "keeper") {
            // A second funded offer and different referrer still share the same shop lock.
            const second = await participant(seller);
            await second.page.goto(origin + "/merchant/new");
            await second.click("Review funding");
            await second.consent();
            await second.click("Connect and review fees");
            await second.wait("Ready to fund");
            second.approve("fund");
            await second.click("Fund offer · 10 umec");
            await second.wait("Funding confirmed");
            const secondOffer = await second.copy("Copy invitation");
            assert.notEqual(secondOffer, invite);
            const partner = await participant(account());
            await partner.page.goto(secondOffer);
            await partner.consent();
            await partner.click("Get my link");
            await partner.wait("Your recommendation link");
            const otherLink = await partner.copy("Copy buyer link");
            assert.notEqual(otherLink, url);
            await checkRepeat(otherLink, "already rewarded a purchase linked to your ME ID");
            assert.equal(await rpc.getTransactionCount({ address: buyer.address }), 2);
            assert.equal(await rpc.getBalance({ address }), 10n * evmUnitsPerUmec);
          }
          assert.deepEqual(errors, []);
          process.stdout.write(
            JSON.stringify({
              mode,
              scenario,
              width,
              network: "local-anvil",
              wallet: "fixture",
              funded: true,
              referral: true,
              declined: true,
              recovered: true,
              payments: 1,
              protectedReserve: true,
              ready: true,
              sharingRevoked: true,
              rewardWithdrawn: mode === "meId",
              result: mode === "wallet" ? "refund withdrawn" : "sale finalized",
            }) + "\n",
          );
        } finally {
          checkout.close();
        }
      });
    } finally {
      server.close();
    }
  };
  // Leave room to advance one pickup window without making the test chain
  // appear to be in the future to either the checkout API or the ledger.
  const genesisTime = scenario === "expire" ? Math.floor(Date.now() / 1000) - 70 : undefined;
  await withAnvil(chain.id, exercise, "paris", genesisTime);
}
