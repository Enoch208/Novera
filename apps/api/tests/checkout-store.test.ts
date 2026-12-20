import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toHex } from "viem";
import { expect, it } from "vitest";
import { openCheckoutStore } from "../src/checkout/store.ts";

const id = (n: number) => toHex(n, { size: 32 });
const wallet = toHex(1, { size: 20 });
const contract = toHex(2, { size: 20 });
const referrer = toHex(3, { size: 20 });
const request = { wallet, key: "request-1", operation: "prepare", input: { price: 10n ** 23n } };
const offer = { item: "Tea", campaignId: id(1), termsHash: id(2), owner: wallet };

it("replays concurrent calls once, scopes keys by wallet and detects conflicts", async () => {
  const store = openCheckoutStore(":memory:", 400, contract);
  try {
    let saved = 0;
    const write = () => () => ({ id: ++saved, amount: request.input.price });
    const results = await Promise.all([store.once(request, write), store.once(request, write)]);
    expect(results[0]).toEqual({ id: 1, amount: String(request.input.price) });
    expect(results[1]).toEqual(results[0]);
    expect(saved).toBe(1);
    await expect(store.once({ ...request, operation: "quote" }, write)).rejects.toThrow(
      "KEY_CONFLICT",
    );
    await expect(store.once({ ...request, input: {} }, write)).rejects.toThrow("KEY_CONFLICT");
    expect((await store.once({ ...request, wallet: referrer }, write)).id).toBe(2);
  } finally {
    store.close();
  }
});

it("rolls back a failed write and lets the caller retry", async () => {
  const store = openCheckoutStore(":memory:", 400, contract);
  try {
    await expect(
      store.once(request, () => () => {
        store.saveCampaign(offer, id(3));
        throw new Error("interrupted");
      }),
    ).rejects.toThrow("interrupted");
    expect(() => store.campaign(offer.campaignId)).toThrow("CAMPAIGN_UNKNOWN");
    await store.once(request, () => () => {
      store.saveCampaign(offer, id(3));
      return offer;
    });
    expect(store.campaign(offer.campaignId)).toEqual(offer);
  } finally {
    store.close();
  }
});

it("keeps a single payout link across restarts, scoped to chain and contract", async () => {
  const dir = mkdtempSync(join(tmpdir(), "novera-store-"));
  const path = join(dir, "checkout.sqlite");
  const link = { campaignId: offer.campaignId, code: "a".repeat(32), referrer };
  try {
    const store = openCheckoutStore(path, 400, contract);
    try {
      store.saveCampaign(offer, id(3));
      await store.once(request, () => () => store.enroll(link));
      expect(store.enroll({ ...link, code: "b".repeat(32) })).toEqual(link);
    } finally {
      store.close();
    }
    const restart = openCheckoutStore(path, 400, contract);
    try {
      expect(restart.referral(link.code)).toEqual(link);
      expect(
        await restart.once(request, () => {
          throw new Error("reissued");
        }),
      ).toEqual(link);
    } finally {
      restart.close();
    }
    for (const other of [
      openCheckoutStore(path, 401, contract),
      openCheckoutStore(path, 400, wallet),
    ]) {
      try {
        expect(() => other.referral(link.code)).toThrow("LINK_UNKNOWN");
      } finally {
        other.close();
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("counts one consenting wallet per activity and offer through the confirmed block", () => {
  const store = openCheckoutStore(":memory:", 400, contract);
  try {
    const a = offer.campaignId;
    const b = id(4);
    store.saveCampaign(offer, id(3));
    store.saveCampaign({ ...offer, campaignId: b }, id(5));
    store.observe(a, wallet, "open", 101n);
    store.observe(a, wallet, "open", 102n);
    store.observe(a, wallet, "checkoutStarted", 103n);
    store.observe(a, referrer, "open", 104n);
    store.observe(b, wallet, "open", 105n);
    expect(store.activity(a, 100n)).toEqual({ optInOpens: 0, optInStarts: 0 });
    expect(store.activity(a, 102n)).toEqual({ optInOpens: 1, optInStarts: 0 });
    expect(store.activity(a, 105n)).toEqual({ optInOpens: 2, optInStarts: 1 });
    expect(store.activity(b, 105n)).toEqual({ optInOpens: 1, optInStarts: 0 });
    store.observe(b, referrer, "checkoutStarted", 106n);
    store.observe(b, referrer, "open", 107n);
    store.observe(b, referrer, "checkoutStarted", 108n);
    expect(store.activity(b, 106n)).toEqual({ optInOpens: 2, optInStarts: 1 });
    expect(store.activity(b, 108n)).toEqual({ optInOpens: 2, optInStarts: 1 });
  } finally {
    store.close();
  }
});

it("pages checkout recovery by wallet and deployment without disclosing signed data", () => {
  const store = openCheckoutStore(":memory:", 400, contract);
  try {
    for (let n = 1; n <= 27; n++) {
      const campaignId = id(n);
      store.saveCampaign({ ...offer, campaignId }, id(n));
      store.enroll({ campaignId, code: String(n).padStart(32, "a"), referrer });
      store.saveIntent(
        {
          wallet,
          operation: "fund",
          id: campaignId,
          campaignId,
          termsHash: id(3),
          dataHash: id(4),
          value: "10",
        },
        100n,
        id(99),
        120n,
      );
    }
    const attempts = store.attempts(wallet);
    expect(attempts.items).toHaveLength(25);
    expect(attempts.next).toBe(id(3));
    expect(store.attempts(wallet, undefined, "fund")).toEqual(attempts);
    expect(store.attempts(wallet, undefined, "pay").items).toEqual([]);
    expect(store.attempts(wallet, id(3), "fund").items.map((i) => i.id)).toEqual([id(2), id(1)]);
    expect(store.attempts(wallet, id(3)).items.map((i) => i.id)).toEqual([id(2), id(1)]);
    expect(store.attempts(referrer, id(3)).items).toHaveLength(0);
    expect(store.links(referrer).next).toBe(id(3));
    expect(store.links(referrer, id(3)).items).toHaveLength(2);
    expect(store.links(wallet).items).toHaveLength(0);
    expect(JSON.stringify(attempts)).not.toContain(id(99));
  } finally {
    store.close();
  }
});
