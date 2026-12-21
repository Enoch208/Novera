<div align="center">

<img src="apps/web/src/assets/brand/novera-mark.svg" alt="Novera" height="88" />

# Novera

[![Live](https://img.shields.io/badge/live-usenovera.xyz-b8f53e)](https://usenovera.xyz/judge)
[![Demo video](https://img.shields.io/badge/demo_video-3%3A27-f484dd)](https://youtu.be/VGHvnGHQoAg)
![Network](https://img.shields.io/badge/ME_Hub-testnet_400-333724)
![Contracts](https://img.shields.io/badge/Solidity-0.8.30-333724)

### Pay for the first sale a customer keeps.

A small shop rewards the people who send it customers.<br/>
The reward is funded up front, waits through the return window, and is paid once, only if the customer keeps the order.

**[Open the live demo](https://usenovera.xyz/judge)** · **[Watch the video](https://youtu.be/VGHvnGHQoAg)** · **[Try the dashboard](https://usenovera.xyz/start)** · **[Check the evidence](docs/release-evidence.md)** · **[Read the summary](docs/Novera-Project-Summary.pdf)**

Built by Team OgX for the Meta Earth Hackathon 2026: HARBOR · Consumer Products and Payments

</div>

## Watch the demo

[![Play the Novera demo video on YouTube](docs/images/demo-video.jpg)](https://youtu.be/VGHvnGHQoAg)

[Full demo · 3:27](https://youtu.be/VGHvnGHQoAg) · [The fix at 0:49](https://youtu.be/VGHvnGHQoAg?t=49) · [First order at 1:28](https://youtu.be/VGHvnGHQoAg?t=88) · [Refund at 1:57](https://youtu.be/VGHvnGHQoAg?t=117) · [Live check at 2:30](https://youtu.be/VGHvnGHQoAg?t=150) · [ME ID at 2:45](https://youtu.be/VGHvnGHQoAg?t=165)

**Contents** · [The problem](#the-problem) · [How it works](#how-it-works) · [Try it](#try-it-in-two-minutes) · [ME Network](#how-novera-uses-me-network) · [On-chain records](#on-chain-records) · [Architecture](#architecture) · [Verify](#verify-it-without-keys) · [Run locally](#run-it-locally) · [Limits](#current-limits)

## The problem

Ada and Tobi both recommend the same lunch shop to one friend. The friend orders through Ada's link, gets the wrong food and is refunded. Later the friend orders again through Tobi's link and keeps it.

**One lunch sold. Who should the shop pay?**

| What the shop does                  | Ada   | Tobi  | Result                                         |
| ----------------------------------- | ----- | ----- | ---------------------------------------------- |
| Pays on every order                 | 2     | 2     | Pays twice for one sale                        |
| Pays the first order, then blocks   | 2     | 0     | Pays for a sale that was refunded              |
| **Novera waits for the kept order** | **0** | **2** | **Pays once, to the person whose sale stayed** |

Novera is for independent pickup sellers who grow by word of mouth, such as campus food vendors, and for the people who already recommend them.

## How it works

1. **The shop funds the reward.** The budget goes into the contract before any link is shared, so anyone can see the money is there.
2. **A friend orders.** The contract holds the payment and reserves one reward for the person who sent them. Nobody has been paid yet.
3. **The reward waits.** A cancellation, a missed pickup or a refund returns the reward to the shop's budget. The buyer can come back and qualify again.
4. **The sale stays.** After the return window, the shop is credited with the sale and the referrer with the reward. Each withdraws their own share.

While an order is open, a second referral for the same buyer is refused across all of that shop's offers. Once an order is kept, that buyer's reward at the shop is used up.

```mermaid
stateDiagram-v2
    [*] --> Paid: Buyer pays, reward reserved
    Paid --> Holding: Buyer confirms pickup
    Paid --> Cancelled: Buyer cancels
    Paid --> Expired: Pickup time passes
    Holding --> Refunded: Shop refunds
    Holding --> Finalized: Return window ends
    Cancelled --> [*]: Reward back in budget
    Expired --> [*]: Reward back in budget
    Refunded --> [*]: Reward back in budget
    Finalized --> [*]: Shop and referrer credited
```

| Action                | Who can do it                                       |
| --------------------- | --------------------------------------------------- |
| Cancel before pickup  | The buyer                                           |
| Confirm pickup        | The buyer                                           |
| Refund after pickup   | The shop, during the return window                  |
| Finalize a kept order | Anyone, after the return window                     |
| Close an offer        | The shop, or anyone after the offer ends            |
| Withdraw a credit     | Only the buyer, shop or referrer it was credited to |

The contract has no pause, upgrade or admin withdrawal function.

## Try it in two minutes

No wallet or sign-in is needed for the recorded sale.

1. Open **[usenovera.xyz/judge](https://usenovera.xyz/judge)** and press **Next** to follow the sale. Ada's order is refunded. Tobi's order is kept.
2. Press **Check live on ME**. Your browser reads the transactions from ME Hub testnet.
3. Compare the [refunded order](https://usenovera.xyz/judge/receipts/a) with the [kept order](https://usenovera.xyz/judge/receipts/b).
4. Open **Two wallets** to see the wallet rule beside the shared identity rule. This tab shows a local contract test.
5. To use the app yourself, open the [dashboard](https://usenovera.xyz/start) with a test wallet.

|                                                              Follow the sale                                                              |                                                            Read the receipt                                                             |
| :---------------------------------------------------------------------------------------------------------------------------------------: | :-------------------------------------------------------------------------------------------------------------------------------------: |
| [![The recorded sale. Ada's reward is reserved while Tobi's offer stays available.](docs/images/replay.png)](https://usenovera.xyz/judge) | [![Receipt for the kept order with its payment details and timeline.](docs/images/receipt.png)](https://usenovera.xyz/judge/receipts/b) |

## How Novera uses ME Network

**Payments on ME Hub.** Budgets, payments, refunds and withdrawals are native transfers through our contract on ME Hub EVM testnet, chain 400.

**ME ID lookup.** The server finds the Hub account behind a signature, then checks the main account, sub-account and DID in both directions. Try it with your own testnet accounts at [usenovera.xyz/earn/identity](https://usenovera.xyz/earn/identity).

**A contract that reads ME ID itself.** [`packages/me-id-contract`](packages/me-id-contract) is a CosmWasm contract on ME Hub. When someone buys, it asks ME Hub for the buyer's and the referrer's ME ID in the same transaction, holds the payment and sets the reward aside. No Novera server or signer takes part. On ME Hub testnet it paid one reward for the kept order, refused a buyer with no ME ID, and refused the same ME ID a second time. The public site does not use this contract yet.

**Two reward rules for the checkout contract.** The rule is fixed when a contract is deployed.

| Mode            | Rule                                     | Where it runs                                                                         |
| --------------- | ---------------------------------------- | ------------------------------------------------------------------------------------- |
| **ME ID mode**  | One reward per ME ID at each shop        | Ran live on ME Hub testnet on 21 December 2026 with four linked testnet ME IDs        |
| **Wallet mode** | One reward per buyer wallet at each shop | The [public site](https://usenovera.xyz/start), so anyone can try it without an ME ID |

**Why on-chain?** A shop's own database can also stop a double reward, but then the referrer has to trust the shop. Here the money is set aside first, the contract applies the rule, and each person withdraws their share directly.

## On-chain records

Search any hash in the [ME testnet explorer](https://www.explorer-testnet.me/). These are our own test runs with test units. No real goods, customers or revenue are involved.

| Run                                                                                                                                     | Record                                                                                | Contract or transaction                                                                                                                                                                                                                                                              |
| --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **[ME ID sale](apps/api/scripts/me/testnet-me-id.json)**<br/>14 transactions from block 5967272                                         | Contract<br/>Refund<br/>Settlement<br/>Reward withdrawal                              | `0x395873ce6Fd31AfF51B8e8D64c22A583970e80be`<br/>`0x83dcd7602fd29dab7c009e4751c97eda2b12d5a606b82b07d0e933c0119b2a5d`<br/>`0x25fca5c86dcbfcdce375a93f6e10cd8d9a8c99c2394803c2bd1aa21009cf0cc3`<br/>`0xc6eaa5549d910666f482dbda964da9c10f35785361369f942a0d17eca4be508b`              |
| **[ME ID contract](apps/api/scripts/me/testnet-me-id-contract.json)**<br/>10 transactions from block 5968588                            | Contract<br/>Kept order settled<br/>Refused: no ME ID<br/>Refused: ME ID already used | `me1wdrs9q37gnln9yjukm8c2zzplp7rqnapqj2qwhqawd2v8l0a6u5qrph2xr`<br/>`FF57DACDB13B7F162F53F53A329CEB2051482742B2CF40A477FBCCF0FEB3E4E4`<br/>`29BBB2D995C0976A269F8596A0D59B72AF215336D9C297D8E77C79A45E73937D`<br/>`BBA0B0F041D4351BCF5B059FAB76560C873CB00787C91FDC63C5063F46EAB709` |
| **[Wallet sale](apps/api/scripts/me/testnet-history.json)**<br/>14 transactions from block 5948741                                      | Contract<br/>Refund<br/>Settlement<br/>Reward withdrawal                              | `0xcDB7225BFAcd7cB6bE728Ce8B8EccD19b8015c1A`<br/>`0x1e4ef44ca5858491e210d798a034c0d95ef90a9245efd2f2b06eb8d1bb1a93b1`<br/>`0x7b87ba1e27b8b34cb36a122e6c3f73b36ea4000631f90c3f1055cddada8f8820`<br/>`0xfbbf44eaa0f2dce4e6cd27887367497a1ffdaae37c9d4217feed5ea71cf19838`              |
| **[Browser checkout](apps/api/scripts/me/browser-history.json)**<br/>11 transactions from block 5952274<br/>on the wallet sale contract | Settlement                                                                            | `0xa759ed347696694614d2f169679c80281b354cfe8a669c005af2f42930a5c320`                                                                                                                                                                                                                 |
| **[Public site](apps/api/scripts/me/public-checkout.json)**<br/>5 transactions from block 5952476                                       | Contract<br/>Payment<br/>Cancellation                                                 | `0xb58333d329212fdac995a5c986c4fdd206c19516`<br/>`0x95440bf46948214f8ab7cc93668dafc15383e0b7098dc54575c01dfcdb59334f`<br/>`0x6ea09dd207edcfb3788380d36b666c1841878b8e98787ca4456919f0874024d9`                                                                                       |

In the ME ID sale and the wallet sale, the first order was refunded and the buyer withdrew 20. The second order was kept, so the shop withdrew 20 and the second referrer withdrew 2.

## Architecture

```mermaid
flowchart TD
  U["Shop, buyer or referrer"] -->|fund, order, withdraw| W["Next.js app and wallet"]
  W <-->|quote and signed permit| A["Hono API and SQLite"]
  W -->|payment and permit| C["Settlement contract<br/>on ME Hub"]
  A -.->|ME ID lookup| I["ME Hub DID queries"]
  M["ME ID contract<br/>CosmWasm on ME Hub"] -->|reads ME ID on-chain| I
  C -->|events and balances| L["Receipt ledger<br/>and verifiers"]
```

The API signs a short-lived permit that binds the buyer, the offer and the link. The contract checks the permit, takes the payment and reserves the reward in one transaction. If two orders race, only one can reserve the reward.

| Part                                                 | What it does                                                        | Start here                                                                                                                                                                                                             |
| ---------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`packages/contracts`](packages/contracts)           | Holds budgets and payments, applies the reward rule, issues credits | [Settlement](packages/contracts/src/NoveraSettlement.sol) · [Orders](packages/contracts/src/OrderBook.sol) · [Rewards](packages/contracts/src/RewardLedger.sol) · [Permits](packages/contracts/src/PermitVerifier.sol) |
| [`packages/me-id-contract`](packages/me-id-contract) | Reads ME ID on ME Hub and applies the reward rule without a server  | [Contract](packages/me-id-contract/src/lib.rs) · [Tests](packages/me-id-contract/src/tests.rs)                                                                                                                         |
| [`apps/api`](apps/api)                               | Quotes, permits, ME ID lookup and receipts                          | [Checkout](apps/api/src/checkout) · [ME ID lookup](apps/api/src/identity/hub.ts) · [Reward policy](apps/api/src/identity/policy.ts)                                                                                    |
| [`apps/api/src/ledger`](apps/api/src/ledger)         | Rebuilds every receipt from chain events                            | [Sync](apps/api/src/ledger/sync.ts) · [Projection](apps/api/src/ledger/project.ts)                                                                                                                                     |
| [`apps/web`](apps/web)                               | Dashboard, checkout and the public replay                           | [Pages](apps/web/src/app)                                                                                                                                                                                              |
| [`packages/protocol`](packages/protocol)             | Shared contract definitions and types                               | [Package](packages/protocol)                                                                                                                                                                                           |

**Stack** · Solidity 0.8.30, Foundry, OpenZeppelin · Rust, CosmWasm · TypeScript, Node.js 24, Hono, viem, SQLite · Next.js, React

## Verify it without keys

You need [Node.js 24](https://nodejs.org/), [pnpm 10.33.0](https://pnpm.io/installation) and [Foundry](https://getfoundry.sh/).

```sh
git clone https://github.com/Enoch208/Novera.git
cd Novera
pnpm install --frozen-lockfile

pnpm verify:me-id-contract   # the contract that reads ME ID itself
pnpm verify:me-id     # the live ME ID sale on ME Hub
pnpm verify:me        # the wallet sale, rebuilt from chain data
pnpm verify:browser   # the browser checkout run
pnpm verify:public    # the public site run
```

These five commands only read ME Hub testnet. `pnpm verify:me` exits with 0 on a full match, 1 on a contradiction and 2 when the check could not finish, for example if the network was unavailable.

| Local check                    | What it covers                                                                                               |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `pnpm test`                    | 873 app and API tests                                                                                        |
| `pnpm contracts:test`          | 35 contract tests, including fuzzing, deadlines and reentrancy                                               |
| `pnpm test:me-id-contract`     | 10 tests for the ME ID contract (needs [Rust](https://rustup.rs/))                                           |
| `pnpm check:policies`          | Wallet and shared identity rules side by side, with [recorded output](apps/api/scripts/me/policy-check.json) |
| `pnpm check:checkout`          | A full checkout on a local chain, with lost responses and rollbacks                                          |
| `pnpm check:identity-checkout` | ME ID mode on a local chain, with two permits racing for one reward                                          |

[What each run proves, and what it does not](docs/release-evidence.md)

## Run it locally

```sh
pnpm dev:api
# in a second terminal
pnpm dev:web
```

Open [localhost:3040/judge](http://localhost:3040/judge). The API listens on port 8740 and creates its own SQLite tables. You can inspect receipts without any environment files. Funding and payments need a deployed contract and an API signer, covered in [deployment and pilot setup](docs/operations.md).

## Current limits

- The public site limits rewards by wallet, so one person with two wallets can qualify twice there.
- Both ME ID runs came from our scripts with simulated testnet IDs from the ME faucet. They do not show four different people taking part.
- The ME ID contract is separate from the public checkout. It has no pickup step, and only the buyer can return an order.
- On ME Hub an ME ID links to one wallet. We tested two wallets sharing one ID in local tests only.
- After pickup, a refund needs the shop's approval during the return window.
- A buyer who loses a race for the reward can still spend gas on the failed transaction.
- This is testnet software. The contracts have not had an outside audit, and we have not yet run a pilot with an independent shop.

## What was built for HARBOR

The marketplace storefront, its API, the multi-party contracts, the SDK and the indexer existed before HARBOR. They entered this repository in commits [`edbb7e9`](https://github.com/Enoch208/Novera/commit/edbb7e9) and [`a64c061`](https://github.com/Enoch208/Novera/commit/a64c061).

The HARBOR work is the single-reward settlement contract and its permits, the ME ID contract, the ME Hub deployments, ME ID lookup and rewards, the pickup and refund flow, the ledger that rebuilds receipts, the checkout dashboard, the public replay and the verifiers. [See the changes since the import](https://github.com/Enoch208/Novera/compare/a64c061...main).

## Read more

- [Project summary](docs/Novera-Project-Summary.pdf): the four-page PDF for HARBOR
- [Release evidence](docs/release-evidence.md): every run, what it proves and where it stops
- [Operations](docs/operations.md): deployment, browser checks and pilot setup
- [ME ID run script](apps/api/scripts/me/identity-run.ts): how the live ME ID sale was made and how it is verified
