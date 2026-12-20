import { verifySettlementCall } from "./calls.ts";
import { checkoutAbi, metaEarthTestnetId } from "@novera/protocol";
import { isAddressEqual, keccak256, parseAbi, type Address, type Hex, type Transport } from "viem";
import { connect, head } from "../../scripts/me/network.ts";
import { invariant, project, uniqueLogs, type Mined } from "./project.ts";
import { ledgerStore } from "./store.ts";

export const hubConfirmations = 2;
const accounting = parseAbi([
  "function paymentEscrow() view returns (uint256)",
  "function rewardLiability() view returns (uint256)",
  "function creditLiability() view returns (uint256)",
]);
export type Pin = {
  contract: Address;
  deployment: Hex;
  deploymentBlock: string;
  codeHash: Hex;
  signer: Address;
};
type Options = {
  pin: Pin;
  transport: Transport;
  path: string;
  checkpoint?: Hex;
  confirmations?: number;
  expectedMode?: 0 | 1;
};

export async function reconcile(options: Options, mode: "sync" | "rebuild" | "compare" = "sync") {
  const {
    pin,
    transport,
    path,
    checkpoint,
    confirmations = hubConfirmations,
    expectedMode = 0,
  } = options;
  const { contract: address, codeHash, signer, deployment } = pin;
  const start = BigInt(pin.deploymentBlock);
  const client = connect(transport);
  const tip = await head(client, checkpoint);
  invariant(Number.isSafeInteger(confirmations) && confirmations >= 1);
  const db = ledgerStore(
    path,
    ["verified-calls-v1", metaEarthTestnetId, address.toLowerCase(), deployment, codeHash].join(
      ":",
    ),
  );
  try {
    const prior = db.checkpoint();
    if (mode === "compare" && !prior) throw new Error("LEDGER_EMPTY");
    const height =
      mode === "compare" && prior ? prior.height : tip.number - BigInt(confirmations - 1);
    invariant(start <= height && height <= tip.number);
    const at = { address, blockNumber: height };
    const [block, deploy, code, authority, policy] = await Promise.all([
      client.getBlock({ blockNumber: height }),
      client.getTransactionReceipt({ hash: deployment }),
      client.getCode(at),
      client.readContract({ ...at, abi: checkoutAbi, functionName: "PERMIT_SIGNER" }),
      client.readContract({ ...at, abi: checkoutAbi, functionName: "MODE" }),
    ]);
    invariant(
      deploy.status === "success" &&
        deploy.blockNumber === start &&
        deploy.contractAddress &&
        isAddressEqual(deploy.contractAddress, address) &&
        deploy.transactionHash === deployment &&
        (await client.getBlock({ blockNumber: start })).hash === deploy.blockHash &&
        code &&
        keccak256(code) === codeHash &&
        policy === expectedMode &&
        authority === signer,
    );
    let from = start;
    if (mode === "compare") {
      invariant(prior?.hash === block.hash);
      from = height + 1n;
    } else if (mode === "sync" && prior && prior.height <= height) {
      const anchor = await client.getBlock({ blockNumber: prior.height });
      // Rescan eight blocks on normal refresh. A changed checkpoint hash
      // invalidates the entire saved prefix, including deeper forks.
      if (anchor.hash === prior.hash && prior.height >= start + 8n) from = prior.height - 7n;
    }
    const prefix = db.before(from);
    const recent: Mined[] = [];
    for (let n = from; n <= height; n += 1500n) {
      const end = n + 1499n < height ? n + 1499n : height;
      const events = await client.getLogs({ address, fromBlock: n, toBlock: end });
      const page = uniqueLogs(address, events);
      const transactions = [...new Set(page.map((log) => log.transactionHash))];
      for (let i = 0; i < transactions.length; i += 5) {
        await Promise.all(
          transactions.slice(i, i + 5).map(async (hash) => {
            const [receipt, transaction] = await Promise.all([
              client.getTransactionReceipt({ hash }),
              client.getTransaction({ hash }),
            ]);
            const canonical = await client.getBlock({ blockNumber: receipt.blockNumber });
            invariant(
              receipt.status === "success" &&
                receipt.transactionHash === hash &&
                receipt.blockNumber >= n &&
                receipt.blockNumber <= end &&
                canonical.hash === receipt.blockHash &&
                canonical.transactions.includes(hash),
            );
            const expected = page.filter((log) => log.transactionHash === hash);
            const actual = uniqueLogs(address, receipt.logs);
            verifySettlementCall(address, transaction, receipt, actual);
            invariant(
              actual.length === expected.length &&
                uniqueLogs(address, [...expected, ...actual]).length === actual.length,
            );
          }),
        );
      }
      recent.push(...page);
    }
    const logs = [...prefix, ...recent];
    const ledger = project(address, logs);
    const balance = await client.getBalance(at);
    const liabilities = ["paymentEscrow", "rewardLiability", "creditLiability"] as const;
    await Promise.all(
      liabilities.map(async (functionName) => {
        invariant(
          ledger[functionName] ===
            (await client.readContract({ ...at, abi: accounting, functionName })),
        );
      }),
    );
    for (const campaign of ledger.campaigns) {
      const args = [campaign.campaignId] as const;
      const request = { ...at, abi: checkoutAbi, args };
      const [[terms, budget], termsHash, closed, reclaimed] = await Promise.all([
        client.readContract({ ...request, functionName: "campaign" }),
        client.readContract({ ...request, functionName: "termsHashOf" }),
        client.readContract({ ...request, functionName: "closed" }),
        client.readContract({ ...request, functionName: "reclaimed" }),
      ]);
      invariant(
        terms.owner === campaign.owner &&
          campaign.termsHash === termsHash &&
          closed === campaign.closed &&
          reclaimed === campaign.reclaimed &&
          campaign.available === budget.available &&
          campaign.reserved === budget.reserved &&
          campaign.finalized === budget.finalized,
      );
    }
    const surplus =
      balance - ledger.rewardLiability - ledger.paymentEscrow - ledger.creditLiability;
    invariant(
      surplus >= 0n && (await client.getBlock({ blockNumber: height })).hash === block.hash,
    );
    if (mode !== "compare") db.save(prior?.revision, from, recent, height, block.hash);
    return {
      ...ledger,
      contract: address,
      chainId: metaEarthTestnetId,
      policy,
      height,
      hash: block.hash,
      timestamp: block.timestamp,
      latest: tip.number,
      confirmations: tip.number - height + 1n,
      events: logs.length,
      balance,
      surplus,
    };
  } finally {
    db.close();
  }
}
export type Snapshot = Awaited<ReturnType<typeof reconcile>>;
