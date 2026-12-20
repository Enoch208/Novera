import { fundingReader } from "./funding.ts";
import type { IdentityPolicy } from "../identity/policy.ts";
import { statementReader } from "../ledger/account.ts";
import type { Snapshot as LedgerSnapshot } from "../ledger/sync.ts";
import { randomBytes } from "node:crypto";
import {
  checkoutAbi,
  eligibilityMode,
  freezeDraft,
  type OfferDraft,
  type TransactionInput,
  type SettlementAction,
  hashCampaignTerms,
  merchantPermitData,
  metaEarthTestnetId,
  orderPermitData,
  permitDomain,
  policyVersion,
  publicReceiptV1,
  settlementTimeline,
  referralPayee,
  walletBuyerTag,
  walletMerchantScope,
  type CampaignInput,
  type CampaignTerms,
  type QuoteInput,
} from "@novera/protocol";
import {
  createPublicClient,
  decodeFunctionData,
  type Transport,
  encodeAbiParameters,
  encodeFunctionData,
  keccak256,
  stringToHex,
  toHex,
  type Address,
  type Hex,
} from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { checkRetry, simulate } from "./preflight.ts";
import { checkoutHash, reconcileTransaction, verifyCall } from "./receipts.ts";
import { action, campaignActions, orderView } from "./orders.ts";
import type { ReadSnapshot, Snapshot } from "./chain.ts";
import { CheckoutError, openCheckoutStore, type Offer } from "./store.ts";

const id = () => toHex(randomBytes(32));
const commitment = (value: string) => keccak256(stringToHex(value));
const itemCommitment = (item: string, note?: string) =>
  note
    ? keccak256(encodeAbiParameters([{ type: "string" }, { type: "string" }], [item, note]))
    : commitment(item);
const deadline = (timestamp: bigint, endsAt: bigint) =>
  timestamp + 120n < endsAt ? timestamp + 120n : endsAt;

type Options = {
  address: Address;
  signer: Pick<PrivateKeyAccount, "signTypedData">;
  read: ReadSnapshot;
  transport?: Transport;
  quantum?: bigint;
  confirmations?: number;
  identity?: IdentityPolicy;
  ledger?: () => Promise<LedgerSnapshot>;
  path: string;
  webOrigin: string;
};

export function createCheckout({
  address,
  signer,
  read,
  transport,
  quantum = 1n,
  confirmations = 1,
  identity,
  ledger,
  path,
  webOrigin,
}: Options) {
  const chainId = metaEarthTestnetId;
  const client = transport && createPublicClient({ transport, cacheTime: 0 });
  if (!Number.isSafeInteger(confirmations) || confirmations < 1)
    throw new RangeError("Invalid confirmation depth.");
  const verifyFunding = client && fundingReader(client, address, confirmations);
  const domain = permitDomain(chainId, address);
  if (identity && identity.contract !== address) throw new RangeError("Wrong ME ID deployment.");
  const store = openCheckoutStore(path, chainId, address, !!identity);
  const profile = identity ? "meId" : "wallet";
  const mode = eligibilityMode[profile];
  const statement =
    ledger &&
    statementReader(
      ledger,
      { contract: address, policy: mode, confirmations, head: read },
      (id, height) => store.activity(id, height),
    );
  const merchant = (offer: Offer) =>
    identity ? store.merchantScope(offer.campaignId) : walletMerchantScope(offer.owner);
  async function allowIdentity(snapshot?: Snapshot) {
    if (!identity) return;
    // Check the deployment before a third-party lookup, then refresh chain time
    // after it completes so a slow provider cannot extend a permit.
    if (!snapshot) await read();
    store.verifyKey(identity.pin());
  }
  const transaction = (from: Address, value: bigint, data: Hex) => ({
    chainId,
    from,
    to: address,
    value,
    data,
  });

  function prepare(owner: Address, key: string, draft: CampaignInput | OfferDraft) {
    return store.once({ wallet: owner, key, operation: "prepare", input: draft }, async () => {
      if ("status" in draft && draft.mode !== profile)
        throw new CheckoutError(409, "MODE_MISMATCH");
      await allowIdentity();
      const merchantScope = identity
        ? await identity.merchantScope(owner)
        : walletMerchantScope(owner);
      const { timestamp, blockNumber } = await read();
      const input = "status" in draft ? freezeDraft(draft, timestamp) : draft;
      const { item, price, reward, fundingAmount, endsAt, pickupSeconds, holdSeconds } = input;
      if (price % quantum || reward % quantum)
        throw new CheckoutError(409, "UNSUPPORTED_PRECISION");
      if (endsAt <= timestamp) throw new CheckoutError(409, "CAMPAIGN_ENDED");
      const campaignId = id();
      const terms: CampaignTerms = {
        campaignId,
        owner,
        merchantScope,
        mode,
        price,
        reward,
        endsAt,
        pickupSeconds,
        holdSeconds,
        itemCommitment: itemCommitment(item, input.pickupNote),
        policyVersion,
      };
      const termsHash = hashCampaignTerms(terms);
      const permit = {
        owner,
        merchantScope,
        mode,
        termsHash,
        fundingAmount,
        nonce: id(),
        deadline: deadline(timestamp, endsAt),
      };
      const signature = await signer.signTypedData(merchantPermitData(domain, permit));
      const data = encodeFunctionData({
        abi: checkoutAbi,
        functionName: "createCampaign",
        args: [terms, permit, signature],
      });
      return () => {
        store.saveCampaign(
          {
            campaignId,
            owner,
            item,
            termsHash,
            ...(input.pickupNote ? { pickupNote: input.pickupNote } : {}),
          },
          permit.nonce,
          identity ? merchantScope : undefined,
        );
        store.saveIntent(
          {
            operation: "fund",
            id: campaignId,
            campaignId,
            wallet: owner,
            value: String(fundingAmount),
            dataHash: keccak256(data),
            termsHash,
          },
          blockNumber,
          data,
          permit.deadline,
        );
        return { terms, permit, signature, transaction: transaction(owner, fundingAmount, data) };
      };
    });
  }

  async function inspect(offer: Offer, buyer?: Address, buyerTag?: Hex) {
    const scope = merchant(offer);
    const snapshot = await read(
      offer,
      buyer,
      identity && buyerTag ? { scope, buyerTag } : undefined,
    );
    const { timestamp, blockNumber, campaign } = snapshot;
    if (!campaign) throw new CheckoutError(503, "CHAIN_UNAVAILABLE");
    const { owner, endsAt, price, reward, pickupSeconds, holdSeconds, merchantScope } = campaign;
    const expected = hashCampaignTerms({
      campaignId: offer.campaignId,
      itemCommitment: itemCommitment(offer.item, offer.pickupNote),
      owner,
      merchantScope,
      mode,
      price,
      reward,
      endsAt,
      pickupSeconds,
      holdSeconds,
      policyVersion,
    });
    if (
      owner !== offer.owner ||
      merchantScope !== scope ||
      campaign.termsHash !== offer.termsHash ||
      expected !== offer.termsHash
    ) {
      throw new CheckoutError(503, "SETTLEMENT_MISMATCH");
    }
    const fundingReceipt = verifyFunding
      ? await verifyFunding(store.intent(offer.campaignId, offer.owner, "fund"), snapshot)
      : null;
    const unavailable =
      campaign.closed || endsAt <= timestamp
        ? "CAMPAIGN_ENDED"
        : campaign.available < reward
          ? "BUDGET_EXHAUSTED"
          : null;
    return { timestamp, blockNumber, campaign, unavailable, fundingReceipt };
  }

  function share(code: string) {
    const url = webOrigin + "/r/" + code;
    const whatsapp = new URL("https://wa.me/");
    whatsapp.searchParams.set("text", url);
    return { url, qrUrl: url + "/qr.png", whatsappUrl: whatsapp.href };
  }

  async function enroll(referrer: Address, key: string, campaignId: Hex) {
    const link = await store.once(
      { wallet: referrer, key, operation: "enroll", input: campaignId },
      async () => {
        const offer = store.campaign(campaignId);
        if (offer.owner === referrer) throw new CheckoutError(403, "SELF_REFERRAL");
        const previousCode = identity ? store.enrollmentCode(campaignId, referrer) : null;
        await allowIdentity();
        const binding = await identity?.enroll(offer.owner, referrer, merchant(offer));
        const { unavailable } = await inspect(offer);
        if (unavailable) throw new CheckoutError(409, unavailable);
        return () => {
          const link = store.enroll(
            {
              campaignId,
              referrer,
              code: randomBytes(24).toString("base64url"),
            },
            binding,
            previousCode,
          );
          return { ...link, url: webOrigin + "/r/" + link.code };
        };
      },
    );
    // A retry can find a response cached before re-enrollment.
    if (identity && store.enrollmentCode(campaignId, referrer) !== link.code)
      throw new CheckoutError(409, "ENROLLMENT_CHANGED");
    return { ...link, ...share(link.code) };
  }

  function referralUrl(code: string) {
    return share(store.referral(code).code).url;
  }

  async function publicOffer(campaignId: Hex) {
    const offer = store.campaign(campaignId);
    const { blockNumber, campaign, unavailable, fundingReceipt } = await inspect(offer);
    return {
      chainId,
      contract: address,
      mode: profile,
      fundingReceipt,
      campaignId,
      item: offer.item,
      pickupNote: offer.pickupNote ?? null,
      remainingSlots: String(campaign.available / campaign.reward),
      termsHash: offer.termsHash,
      seller: offer.owner,
      price: String(campaign.price),
      reward: String(campaign.reward),
      endsAt: String(campaign.endsAt),
      pickupSeconds: campaign.pickupSeconds,
      holdSeconds: campaign.holdSeconds,
      blockNumber: String(blockNumber),
      available: !unavailable,
      reason: unavailable,
    };
  }

  async function linkDetails(wallet: Address, campaignId: Hex) {
    const code = store.enrollmentCode(campaignId, wallet);
    if (!code) throw new CheckoutError(404, "LINK_UNKNOWN");
    const offer = await publicOffer(campaignId);
    // Rotation while the chain was being read invalidates the old share URL.
    if (store.enrollmentCode(campaignId, wallet) !== code)
      throw new CheckoutError(409, "ENROLLMENT_CHANGED");
    return {
      chainId,
      contract: address,
      mode: profile,
      campaignId,
      item: offer.item,
      seller: offer.seller,
      price: offer.price,
      reward: offer.reward,
      holdSeconds: offer.holdSeconds,
      endsAt: offer.endsAt,
      remainingSlots: offer.remainingSlots,
      reason: offer.reason,
      block: offer.blockNumber,
      fundingReceipt: offer.fundingReceipt,
      payeeCommitment: referralPayee(code, wallet),
    };
  }

  async function resolve(code: string) {
    const { campaignId, referrer } = store.referral(code);
    const offer = await publicOffer(campaignId);
    // An invitation can rotate while the Hub reads are in flight.
    store.referral(code);
    return {
      ...offer,
      payeeCommitment: referralPayee(code, referrer),
      referrer: referrer.slice(0, 6) + "…" + referrer.slice(-4),
    };
  }

  function recordActivity(
    wallet: Address,
    key: string,
    code: string,
    event: "open" | "checkoutStarted",
  ) {
    return store.once({ wallet, key, operation: "activity", input: { code, event } }, async () => {
      const { campaignId, referrer } = store.referral(code);
      const offer = store.campaign(campaignId);
      if (wallet === referrer || wallet === offer.owner)
        throw new CheckoutError(403, "SELF_REFERRAL");
      const { blockNumber, unavailable } = await inspect(offer);
      if (unavailable && event === "checkoutStarted") throw new CheckoutError(409, unavailable);
      return () => {
        // Recheck the link after the network round trip in case of re-enrollment.
        store.referral(code);
        store.observe(campaignId, wallet, event, blockNumber);
        return { accepted: true };
      };
    });
  }

  async function quote(buyer: Address, key: string, input: QuoteInput) {
    const result = await store.once({ wallet: buyer, key, operation: "quote", input }, async () => {
      const { code, termsHash } = input;
      const { campaignId, referrer } = store.referral(code);
      const offer = store.campaign(campaignId);
      if (offer.termsHash !== termsHash) throw new CheckoutError(409, "TERMS_CHANGED");
      if (buyer === offer.owner || buyer === referrer || offer.owner === referrer) {
        throw new CheckoutError(403, "SELF_REFERRAL");
      }
      await allowIdentity();
      const scope = merchant(offer);
      const buyerTag = identity
        ? await identity.quote(
            offer.owner,
            referrer,
            buyer,
            scope,
            store.identityLink(code).binding,
          )
        : walletBuyerTag(scope, buyer);
      const { timestamp, blockNumber, campaign, unavailable } = await inspect(
        offer,
        buyer,
        buyerTag,
      );
      if (unavailable === "CAMPAIGN_ENDED") throw new CheckoutError(409, unavailable);
      const { merchantScope, price, reward, endsAt, rewardStatus } = campaign;
      if (rewardStatus === 1) throw new CheckoutError(409, "REWARD_PENDING");
      if (rewardStatus === 3) throw new CheckoutError(409, "REWARD_ALREADY_EARNED");
      if (rewardStatus !== 0) throw new CheckoutError(503, "CHAIN_UNAVAILABLE");

      if (unavailable) throw new CheckoutError(409, unavailable);

      // An offer can change after this read. Only a successful payment reserves a reward.
      const permit = {
        orderId: id(),
        campaignId,
        termsHash,
        merchantScope,
        buyer,
        buyerTag,
        referrer,
        linkCommitment: commitment(code),
        price,
        reward,
        nonce: id(),
        deadline: deadline(timestamp, endsAt),
      };
      const signature = await signer.signTypedData(orderPermitData(domain, permit));
      const data = encodeFunctionData({
        abi: checkoutAbi,
        functionName: "pay",
        args: [permit, signature],
      });
      return () => {
        store.saveQuote(permit.orderId, code, buyer, permit.nonce);
        store.saveIntent(
          {
            operation: "pay",
            id: permit.orderId,
            campaignId,
            wallet: buyer,
            value: String(price),
            dataHash: keccak256(data),
            termsHash,
          },
          blockNumber,
          data,
          permit.deadline,
        );
        return { permit, signature, transaction: transaction(buyer, price, data) };
      };
    });
    if (identity) store.identityLink(input.code);
    return result;
  }

  // Recover only the authority to act on an existing on-chain position.
  // Private quotes, pickup notes and sharing consent stay in the local store.
  async function requireActor(wallet: Address, operation: SettlementAction, id: Hex) {
    if (operation === "withdraw" || operation === "expirePickup" || operation === "finalize")
      return;
    const campaign = operation === "close" || operation === "reclaimAvailable";
    let role: string | undefined;
    try {
      if (campaign) {
        if (store.campaign(id).owner !== wallet) throw new CheckoutError(404, "CAMPAIGN_UNKNOWN");
        return;
      }
      const purchase = store.purchase(id, wallet);
      role =
        purchase.wallet === wallet ? "buyer" : purchase.seller === wallet ? "seller" : "referrer";
    } catch (error) {
      if (!statement || !(error instanceof CheckoutError) || error.status !== 404) throw error;
      const confirmed = await statement(wallet);
      if (campaign) {
        if (confirmed.campaigns.some((c) => c.campaignId === id)) return;
        throw error;
      }
      role = confirmed.orders.find((o) => o.orderId === id)?.role;
      if (!role) throw error;
    }
    if (operation === "refund") {
      if (role !== "seller") throw new CheckoutError(403, "SELLER_ONLY");
    } else if (role !== "buyer") throw new CheckoutError(403, "BUYER_ONLY");
  }

  async function preflight(wallet: Address, operation: TransactionInput["operation"], id: Hex) {
    if (!client) throw new CheckoutError(503, "CHAIN_UNAVAILABLE");
    if (operation === "fund" || operation === "pay") {
      const intent = store.intent(id, wallet, operation);
      const { data, deadline } = store.prepared(id);
      if (keccak256(data) !== intent.dataHash) throw new CheckoutError(503, "SETTLEMENT_MISMATCH");
      const offer = store.campaign(intent.campaignId);
      const snapshot = await read();
      await checkRetry(client, address, operation, id, snapshot, deadline);
      if (identity) {
        await allowIdentity(snapshot);
        const scope = merchant(offer);
        if (operation === "fund") {
          if ((await identity.merchantScope(wallet)) !== scope)
            throw new CheckoutError(409, "ENROLLMENT_CHANGED");
        } else {
          const { referrer, code } = store.purchase(id, wallet);
          const tag = await identity.quote(
            offer.owner,
            referrer,
            wallet,
            scope,
            store.identityLink(code).binding,
          );
          const call = decodeFunctionData({ abi: checkoutAbi, data });
          if (call.functionName !== "pay" || call.args[0].buyerTag !== tag)
            throw new CheckoutError(409, "ENROLLMENT_CHANGED");
        }
      }
      const result = await simulate(
        client,
        { chainId, from: wallet, to: address, value: intent.value, data },
        identity ? await read() : snapshot,
        deadline,
      );
      store.prepared(id);
      if (identity && operation === "pay") store.identityLink(store.purchase(id, wallet).code);
      return result;
    }
    const snapshot = await read();
    if (operation === "withdraw") {
      const [payee, , amount] = await client.readContract({
        address,
        abi: checkoutAbi,
        functionName: "credits",
        args: [id],
        blockNumber: snapshot.blockNumber,
      });
      if (payee !== wallet || amount === 0n) throw new CheckoutError(404, "CREDIT_UNKNOWN");
    } else await requireActor(wallet, operation, id);
    // Anyone may advance a due order. Simulation checks the on-chain
    // deadline without granting the caller access to the private order.
    return simulate(client, action(wallet, address, operation, id).transaction, snapshot);
  }

  function track(wallet: Address, key: string, input: TransactionInput) {
    return store.once({ wallet, key, operation: "track", input }, async () => {
      const { operation, id: subject, hash } = input;
      if (operation === "fund" || operation === "pay") {
        store.intent(subject, wallet, operation);
        return () => store.track(subject, hash, id());
      }
      await requireActor(wallet, operation, subject);
      // A wallet may submit its hash while the RPC is still unaware of it.
      // This reference conveys no payment status or right to a credit.
      return () => store.trackAction(wallet, operation, subject, hash, id());
    });
  }

  async function tracked(wallet: Address, trackingId: Hex) {
    const trackedAction = store.trackedAction(trackingId, wallet);
    const intent = trackedAction ?? store.tracked(trackingId, wallet);
    if (!client) throw new CheckoutError(503, "CHAIN_UNAVAILABLE");
    const { blockNumber } = await read();
    const expected =
      "campaignId" in intent
        ? intent
        : {
            ...intent,
            wallet,
            value: "0",
            dataHash: keccak256(
              action(wallet, address, intent.operation, intent.id).transaction.data,
            ),
          };
    const outcome = await reconcileTransaction(client, address, expected, blockNumber);
    return {
      trackingId,
      operation: intent.operation,
      id: intent.id,
      ...outcome,
      requiredConfirmations: confirmations,
      status:
        outcome.status === "confirmed" && BigInt(outcome.confirmations) < BigInt(confirmations)
          ? ("confirming" as const)
          : outcome.status,
    };
  }

  async function recover(wallet: Address, operation: "fund" | "pay", id: Hex) {
    const intent = store.intent(id, wallet, operation);
    if (!client) throw new CheckoutError(503, "CHAIN_UNAVAILABLE");
    const { blockNumber } = await read();
    // Prefer the canonical event over a submitted, replaced or unrelated wallet hash.
    const eventHash = await checkoutHash(client, address, intent, blockNumber);
    const hash = eventHash ?? store.latestSubmission(id);
    const result = hash ? await verifyCall(client, address, hash, intent, blockNumber) : null;
    const depth = result && "confirmations" in result ? result.confirmations : null;
    return {
      chainId,
      contract: address,
      mode: profile,
      wallet,
      operation,
      id,
      value: intent.value,
      block: String(blockNumber),
      hash: hash ?? null,
      requiredConfirmations: confirmations,
      confirmations: depth,
      status:
        depth !== null && BigInt(depth) < BigInt(confirmations)
          ? ("confirming" as const)
          : (result?.status ?? ("unseen" as const)),
    };
  }

  async function dashboard(wallet: Address, role: "seller" | "buyer" | "referrer") {
    if (!statement) throw new CheckoutError(503, "LEDGER_UNAVAILABLE");
    const data = await statement(wallet);
    const names = new Map<Hex, string | null>();
    function name(id: Hex) {
      if (!names.has(id)) {
        try {
          names.set(id, store.campaign(id).item);
        } catch (error) {
          if (!(error instanceof CheckoutError) || error.status !== 404) throw error;
          names.set(id, null);
        }
      }
      return names.get(id) ?? null;
    }
    const campaigns =
      role === "seller"
        ? data.campaigns.map((c) => ({
            campaignId: c.campaignId,
            item: name(c.campaignId),
            closed: c.closed,
            endsAt: c.endsAt,
            available: c.available,
            reserved: c.reserved,
            earned: c.earned,
            reclaimed: c.reclaimed,
            deposit: c.deposit,
            kept: c.metrics.finalized,
            refunded: c.metrics.refunded,
            fundedAtBlock: c.fundedAtBlock,
            activity: c.activity,
            metrics: c.metrics,
          }))
        : [];
    const kind = { seller: "saleProceeds", buyer: "buyerRefund", referrer: "referralReward" }[role];
    const payouts = new Map(
      data.credits
        .filter((c) => c.kind === kind)
        .map((c) => [c.sourceId, c.withdrawn ? ("withdrawn" as const) : ("claimable" as const)]),
    );
    const orders = data.orders
      .filter((o) => o.role === role)
      .map((o) => ({
        orderId: o.orderId,
        campaignId: o.campaignId,
        item: name(o.campaignId),
        status: o.status,
        price: o.price,
        reward: o.reward,
        rewardStatus: o.rewardStatus,
        payoutStatus: payouts.get(o.orderId) ?? null,
        pickupBy: o.pickupBy,
        unlockAt: o.unlockAt,
        readyAt: store.ready(o.orderId, o.payment.transaction),
        block: o.payment.block,
        logIndex: o.payment.logIndex,
      }));
    return {
      chainId,
      contract: address,
      mode: profile,
      role,
      wallet,
      block: data.block,
      timestamp: data.timestamp,
      stale: data.stale,
      campaigns,
      orders,
    };
  }

  async function order(wallet: Address, orderId: Hex) {
    const expected = store.purchase(orderId, wallet);
    if (!client) throw new CheckoutError(503, "CHAIN_UNAVAILABLE");
    const view = await orderView(client, address, wallet, expected, await read());
    const readyAt = "payment" in view ? store.ready(orderId, view.payment.transaction) : null;
    const confirmedThrough = BigInt(view.blockNumber) - BigInt(confirmations - 1);
    const latest =
      "payment" in view
        ? [
            view.payment,
            view.pickup,
            view.resolution,
            ...view.credits.flatMap((c) => [c.issued, c.withdrawn]),
          ].reduce(
            (highest, ref) => (ref && BigInt(ref.block) > highest ? BigInt(ref.block) : highest),
            0n,
          )
        : null;
    const buyer = wallet === expected.wallet;
    const details = "payment" in view ? store.campaign(view.campaignId) : null;
    return {
      ...view,
      item: details?.item ?? null,
      pickupNote: buyer || wallet === expected.seller ? (details?.pickupNote ?? null) : null,
      ...(buyer
        ? {
            publicId:
              "payment" in view && view.resolution
                ? store.receiptLink(orderId, view.payment.transaction, view.resolution.transaction)
                : null,
          }
        : {}),
      readyAt,
      requiredConfirmations: confirmations,
      confirmedThrough: confirmedThrough >= 0n ? String(confirmedThrough) : null,
      confirmationState:
        latest === null ? "unpaid" : latest > confirmedThrough ? "confirming" : "confirmed",
    };
  }

  function markReady(wallet: Address, key: string, orderId: Hex) {
    return store.once({ wallet, key, operation: "ready", input: orderId }, async () => {
      if (store.purchase(orderId, wallet).seller !== wallet)
        throw new CheckoutError(403, "SELLER_ONLY");
      const view = await order(wallet, orderId);
      if (
        !("payment" in view) ||
        view.status !== "paid" ||
        view.confirmationState !== "confirmed" ||
        BigInt(view.timestamp) >= BigInt(view.payment.pickupBy)
      )
        throw new CheckoutError(409, "PICKUP_NOT_OPEN");
      return () => store.markReady(orderId, view.payment.transaction, view.timestamp);
    });
  }

  function publish(wallet: Address, key: string, orderId: Hex) {
    return store.once({ wallet, key, operation: "publish", input: orderId }, async () => {
      if (store.purchase(orderId, wallet).wallet !== wallet)
        throw new CheckoutError(403, "BUYER_ONLY");
      const view = await order(wallet, orderId);
      if (!("payment" in view) || !view.resolution)
        throw new CheckoutError(409, "ORDER_NOT_RESOLVED");
      if (!view.confirmedThrough || BigInt(view.resolution.block) > BigInt(view.confirmedThrough))
        throw new CheckoutError(409, "RESOLUTION_CONFIRMING");
      const resolution = view.resolution.transaction;
      return () =>
        store.publish(
          orderId,
          randomBytes(24).toString("base64url"),
          view.payment.transaction,
          resolution,
        );
    });
  }

  function revoke(wallet: Address, key: string, orderId: Hex) {
    return store.once({ wallet, key, operation: "revoke", input: orderId }, () => {
      if (store.purchase(orderId, wallet).wallet !== wallet)
        throw new CheckoutError(403, "BUYER_ONLY");
      return () => store.revoke(orderId);
    });
  }

  async function confirmedOrder(wallet: Address, orderId: Hex) {
    const expected = store.purchase(orderId, wallet);
    if (!client) throw new CheckoutError(503, "CHAIN_UNAVAILABLE");
    // Reconstruct both timelines at the last confirmed height.
    // An in-flight withdrawal cannot make a credit appear paid prematurely.
    const head = await read();
    const height = head.blockNumber - BigInt(confirmations - 1);
    if (height < 0n) throw new CheckoutError(503, "CHAIN_UNAVAILABLE");
    const block = await client.getBlock({ blockNumber: height });
    const times = new Map<bigint, bigint>();
    const view = await orderView(
      client,
      address,
      wallet,
      expected,
      {
        blockNumber: height,
        blockHash: block.hash,
        timestamp: block.timestamp,
      },
      times,
    );
    return { height, times, view };
  }

  async function history(wallet: Address, orderId: Hex) {
    const { view, times, height } = await confirmedOrder(wallet, orderId);
    if (!("payment" in view)) throw new CheckoutError(409, "ORDER_CONFIRMING");
    const timeline = settlementTimeline(view, times).map((event) => {
      const credit = view.credits.find((c) => {
        const ref = event.name === "CreditIssued" ? c.issued : c.withdrawn;
        return ref?.transaction === event.transaction && ref.logIndex === event.logIndex;
      });
      return { ...event, kind: credit?.kind ?? null };
    });
    return {
      chainId,
      contract: address,
      mode: profile,
      orderId,
      status: view.status,
      confirmedThrough: String(height),
      timeline,
    };
  }

  async function proof(publicId: string) {
    const record = store.published(publicId);
    const { view, times, height } = await confirmedOrder(record.buyer, record.purchase);
    if (
      !("payment" in view) ||
      view.payment.transaction !== record.payment ||
      view.resolution?.transaction !== record.resolution
    )
      throw new CheckoutError(404, "PROOF_UNKNOWN");
    store.published(publicId);
    return {
      ...publicReceiptV1(view, times, profile),
      confirmedThrough: String(height),
      requiredConfirmations: confirmations,
    };
  }

  async function funding(wallet: Address, campaignId: Hex) {
    const offer = store.campaign(campaignId);
    if (offer.owner !== wallet) throw new CheckoutError(404, "CAMPAIGN_UNKNOWN");
    const { blockNumber, campaign, unavailable, fundingReceipt } = await inspect(offer);
    const { available, reserved, finalized, reclaimed, reward, closed } = campaign;
    if (reserved === undefined || finalized === undefined || reclaimed === undefined)
      throw new CheckoutError(503, "CHAIN_UNAVAILABLE");
    const total = available + reserved + finalized + reclaimed;
    const intent = store.intent(campaignId, wallet, "fund");
    if (String(total) !== intent.value) throw new CheckoutError(503, "SETTLEMENT_MISMATCH");
    const actions = campaignActions(wallet, address, campaignId, closed, available);
    return {
      ...offer,
      fundingReceipt,
      blockNumber: String(blockNumber),
      closed,
      reason: unavailable,
      price: String(campaign.price),
      reward: String(reward),
      pickupSeconds: campaign.pickupSeconds,
      holdSeconds: campaign.holdSeconds,
      endsAt: String(campaign.endsAt),
      deposit: String(total),
      remainingSlots: String(available / reward),
      available: String(available),
      reserved: String(reserved),
      finalized: String(finalized),
      reclaimed: String(reclaimed),
      actions,
    };
  }

  return {
    profile,
    deployment: { chainId, contract: address, mode: profile, origin: webOrigin },
    publicOffer,
    prepare,
    enroll,
    referralUrl,
    linkDetails,
    recordActivity,
    resolve,
    quote,
    track,
    preflight,
    actions(wallet: Address, before?: Hex) {
      return { chainId, contract: address, mode: profile, ...store.actions(wallet, before) };
    },
    recover,
    recoveryList(wallet: Address, operation: "fund" | "pay", before?: Hex) {
      return {
        chainId,
        contract: address,
        mode: profile,
        wallet,
        operation,
        ...store.attempts(wallet, before, operation),
      };
    },
    attempts(wallet: Address, before?: Hex) {
      return { chainId, contract: address, mode: profile, ...store.attempts(wallet, before) };
    },
    links(wallet: Address, before?: Hex) {
      const { items, next } = store.links(wallet, before);
      return {
        chainId,
        contract: address,
        mode: profile,
        next,
        items: items.map((link) => ({ ...link, ...share(link.code) })),
      };
    },
    tracked,
    dashboard,
    order,
    funding,
    markReady,
    publish,
    revoke,
    proof,
    history,
    statement,
    close() {
      store.close();
    },
  } as const;
}
