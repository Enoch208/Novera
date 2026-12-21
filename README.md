# Novera

**Two campaigns. One buyer. Who earns the reward?** A shop puts up a reward before it shares a pickup offer. A successful payment reserves the reward. If the order is refunded, the buyer can qualify again. If the buyer keeps it, the reward is spent across the shop’s offers.

[Watch the sale](https://usenovera.xyz/judge) · [Try the dashboard](https://usenovera.xyz/start) · [Compare two signers](https://usenovera.xyz/earn/identity) · [Evidence and limits](docs/release-evidence.md)

ME Hub EVM testnet, chain 400. Test units only. The public checkout enforces **one reward per buyer wallet per merchant**. The same sale has also run on ME Hub with **one reward per ME ID**, using four testnet ME IDs. Sales are exercises with no real goods or revenue.

## Inspect a sale in 30 seconds

1. Open **Watch a sale** without connecting a wallet. Follow Ada’s recommendation to the refund, then Tobi’s to the kept sale. Compare the [refund](https://usenovera.xyz/judge/receipts/a) and [payout](https://usenovera.xyz/judge/receipts/b). A withdrawal has its own transaction.
2. Choose **Two wallets** and try the second referral before refund and after settlement. These are repeatable local contract tests with a controlled identity mapping. The Hub sale uses one buyer wallet. See [exactly what the comparison proves](docs/release-evidence.md#identity).
3. Run the live verification on the replay. Check a hash in the [ME testnet explorer](https://www.explorer-testnet.me/) or rebuild the evidence below.

## Reproduce without keys

Use Node.js 24, pnpm 10.33.0 and Foundry with `forge` and `anvil` on PATH. From the repository root, install the workspace and allow the compiler to fetch its pinned Solidity version. Hub checks require an available HTTPS testnet RPC with historical reads.

```sh
pnpm install --frozen-lockfile
pnpm verify:me
pnpm verify:browser
pnpm verify:public
pnpm verify:me-id
pnpm check:policies
```

| Check                                                       | What to look for                                                                                                                                         |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Recorded sale](apps/api/scripts/me/testnet.json)           | 14 transactions, 20 returned to the buyer, 20 to the merchant, 2 to the second referrer. Historical balance 18 umec.                                     |
| [ME ID sale](apps/api/scripts/me/testnet-me-id.json)        | 14 transactions on a contract that limits rewards by ME ID. The shop, buyer and both referrers each have an active testnet ME ID linked to their wallet. |
| [Second run](apps/api/scripts/me/browser-history.json)      | 11 further transactions from automated Chrome on the same contract. Two campaigns, two referrers, the same buyer, reward states 1 → 0 → 1 → 3 → 3.       |
| [Public checkout](apps/api/scripts/me/public-checkout.json) | Separate contract creation and four browser transactions. Funding, payment, buyer cancellation and withdrawal of 20 umec.                                |
| [Policy comparison](apps/api/scripts/me/policy-check.json)  | Local Anvil. Two different signing keys. A second signed payment succeeds under the wallet rule and reverts with a shared identity tag.                  |

`pnpm verify:me` exits 0 on a complete match, 1 on contradiction and 2 on unavailable or incomplete verification. Read the historic result at its own block. Later orders can change today's balance. `pnpm me:sync` reconstructs the original contract’s full history in local SQLite. `pnpm me:compare` independently rebuilds and compares it. `pnpm me:export` and `pnpm me:check-export` create and validate the original evidence package. The live and historical commands never require signing.

## Run the dashboard

```sh
pnpm dev:api
# In another terminal at the repository root
pnpm dev:web
```

Open [the local replay](http://localhost:3040/judge). The API listens on loopback at 8740. The Hub path creates its local SQLite tables when needed. No separate migration or legacy marketplace database is required for this path. With no environment files you can inspect receipts. Funding and payment require a correctly pinned deployment and an API signer. See [deployment and pilot setup](docs/operations.md).

For a production build run `pnpm --filter @novera/web build`. To exercise an isolated end-to-end checkout run `pnpm check:checkout` and `pnpm check:identity-checkout`. Also run `pnpm contracts:test` and `pnpm check:me-abi`. The browser checks use installed Chrome. The broader workspace includes separate marketplace services with their own database and chain dependencies.

## Architecture

```mermaid
flowchart LR
  M[Merchant] -->|fund| W[Dashboard and wallet]
  R[Referrer] -->|share offer| B[Buyer]
  B -->|open link| W
  W -->|challenge and quote| A[Loopback API]
  A <-->|terms and recovery| D[(SQLite)]
  A -. optional identity resolution .-> I[Hub DID queries]
  A -->|short lived permit| W
  W -->|wallet sends native value| C[Hub settlement contract]
  C -->|logs and balances| V[Independent verifier]
  C -->|confirmed events| L[Ledger projection]
  L -->|receipts and credits| W
  C -->|withdrawal| P[Buyer, merchant or referrer]
```

A link identifies a beneficiary. A quote can expire or lose a race. The contract checks the permit and reserves the reward atomically on payment. The buyer confirms pickup, the merchant can refund during the hold, and anyone can finalize at maturity. The payee withdraws each credit separately. A buyer who loses the race can still spend gas on a reverted transaction.

The existing marketplace and dashboard foundation supplies the application shell, shared components and general commerce tooling. The ME work covers native-value settlement, signed eligibility, Hub lookup, pickup and refund handling, ledger reconstruction, browser checkout and replay. See [release evidence](docs/release-evidence.md) for boundaries and source references.
