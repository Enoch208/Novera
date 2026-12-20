import { settlementEvents } from "@novera/protocol";
import type { Address, Hex, PublicClient } from "viem";
import { verifyCall, type Intent } from "./receipts.ts";
import { CheckoutError } from "./store.ts";
import type { Snapshot } from "./chain.ts";

type Funding = { transaction: Hex; block: string; blockHash: Hex; logIndex: number };

// A materialized balance alone cannot activate an offer. Find the successful
// transaction even if the funding wallet closed before posting its hash.
export function fundingReader(client: PublicClient, contract: Address, depth: number) {
  const verified = new Map<Hex, Funding>();
  return async (intent: Intent & { fromBlock: string }, snapshot: Snapshot) => {
    const { blockNumber, blockHash } = snapshot;
    const fromBlock = BigInt(intent.fromBlock);
    if (!blockHash || fromBlock > blockNumber) throw new CheckoutError(503, "CHAIN_UNAVAILABLE");
    let funding = verified.get(intent.id);
    if (funding) {
      // Recheck both canonical hashes together on a cache hit. A miss still
      // needs the final head check after the receipt and logs are fetched.
      if (BigInt(funding.block) <= blockNumber) {
        const [creation, head] = await Promise.all([
          client.getBlock({ blockNumber: BigInt(funding.block) }),
          client.getBlock({ blockNumber }),
        ]);
        if (head.hash !== blockHash) throw new CheckoutError(503, "CHAIN_UNAVAILABLE");
        if (creation.hash !== funding.blockHash) funding = undefined;
      } else funding = undefined;
      if (!funding) verified.delete(intent.id);
    }
    if (!funding) {
      const toBlock = blockNumber < fromBlock + 1499n ? blockNumber : fromBlock + 1499n;
      const events = await client.getLogs({
        address: contract,
        event: settlementEvents[0],
        args: { campaignId: intent.id },
        fromBlock,
        toBlock,
        strict: true,
      });
      const [event] = events;
      if (!event || events.length !== 1 || event.removed)
        throw new CheckoutError(503, "FUNDING_UNVERIFIED");
      const transaction = event.transactionHash;
      const proof = await verifyCall(client, contract, transaction, intent, blockNumber);
      if (
        proof.status !== "confirmed" ||
        proof.blockHash !== event.blockHash ||
        proof.block !== String(event.blockNumber) ||
        proof.logIndex !== event.logIndex ||
        event.args.termsHash !== intent.termsHash ||
        event.args.funding !== BigInt(intent.value)
      )
        throw new CheckoutError(503, "FUNDING_UNVERIFIED");
      funding = {
        transaction,
        block: proof.block,
        blockHash: proof.blockHash,
        logIndex: proof.logIndex,
      };
      if ((await client.getBlock({ blockNumber })).hash !== blockHash)
        throw new CheckoutError(503, "CHAIN_UNAVAILABLE");
    }
    const confirmations = blockNumber - BigInt(funding.block) + 1n;
    if (confirmations < BigInt(depth)) throw new CheckoutError(409, "AWAITING_FUNDING");
    const oldest = verified.keys().next();
    if (verified.size >= 256 && !oldest.done && !verified.has(intent.id))
      verified.delete(oldest.value);
    verified.set(intent.id, funding);
    return { ...funding, confirmations: String(confirmations), requiredConfirmations: depth };
  };
}
