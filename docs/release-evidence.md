# What a reviewer can prove

Recorded 20 and 21 December 2026. All live results below are internal tests on ME Hub testnet. The browser used a programmable EVM provider with separate project test keys. A mined payment proves network execution. It cannot establish physical pickup, independent testers, a mobile wallet extension, or why someone declined an order.

## ME ID contract

The [CosmWasm contract](../packages/me-id-contract) `me1wdrs9q37gnln9yjukm8c2zzplp7rqnapqj2qwhqawd2v8l0a6u5qrph2xr` ran on ME Hub testnet on 21 December 2026, starting at block 5968588. The [record](../apps/api/scripts/me/testnet-me-id-contract.json) has 10 transactions.

- It proves that the contract itself reads ME ID on ME Hub. A return freed the only funded reward, the kept order paid Tobi once in `FF57DACDB13B7F162F53F53A329CEB2051482742B2CF40A477FBCCF0FEB3E4E4`, a buyer with no ME ID was refused in `29BBB2D995C0976A269F8596A0D59B72AF215336D9C297D8E77C79A45E73937D`, and the same ME ID was refused a second time in `BBA0B0F041D4351BCF5B059FAB76560C873CB00787C91FDC63C5063F46EAB709`.
- `pnpm verify:me-id-contract` checks those transactions, the final order, the live ME ID status of the five accounts, and that the code on ME Hub has the same hash as the file in this repository.
- It does not show independent users. The accounts are ours and the ME IDs are simulated testnet IDs from the faucet. The public checkout does not use this contract yet.

## Four runs, three contracts

| Evidence                                                    | Contract and blocks                                           | What happened                                                                                                                                                                                                                                             |
| ----------------------------------------------------------- | ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Recorded run](../apps/api/scripts/me/testnet-history.json) | `0xcDB7225BFAcd7cB6bE728Ce8B8EccD19b8015c1A`, 5948741–5948797 | Two budgets of 10 umec. An order of 20 was refunded and the next was kept. Buyer, merchant and referrer withdrew 20, 20 and 2. Network fees are separate.                                                                                                 |
| [Chrome run](../apps/api/scripts/me/browser-history.json)   | Same deployment, starting at 5952274                          | Two more budgets of 2, price 20, reward 1. The browser reopened a paid order, tried competing links, confirmed pickup, refunded, retried, settled and withdrew. Historical state confirms reservation, release, reservation, consumption and persistence. |
| [Public site](../apps/api/scripts/me/public-checkout.json)  | `0xb58333d329212fdac995a5c986c4fdd206c19516`, 5952476–5952556 | A separate API signer, funded offer, 20 paid, cancelled before pickup, full refund withdrawn. A competing link was refused while pending and eligible after cancellation. Those two quote results are browser observations.                               |
| [ME ID run](../apps/api/scripts/me/testnet-me-id.json)      | `0x395873ce6Fd31AfF51B8e8D64c22A583970e80be`, 5967272–5967320 | The recorded run repeated on a contract that limits rewards by ME ID. The first order was refunded, the second was kept, and the same buyer ID qualified again after the refund. Withdrawals were 20, 20 and 2.                                           |

The original contract held 18 umec at the end of the first run. The second run added 4 and paid out 1 from those budgets, leaving 21 observed at block 5952587. The public site's budget belongs to the other contract. Each manifest contains exact hashes. Use the [testnet explorer](https://www.explorer-testnet.me/) search field. An EVM hash may need the RPC verifier when the explorer indexes Cosmos transactions differently.

[Rebuild](../apps/api/src/ledger/sync.ts) checks the pinned creation, chain checkpoint, runtime, authority, canonical heights, transactions, logs and balances. [The projection](../apps/api/src/ledger/project.ts) relates credits to withdrawals. At each snapshot compare deposits to available + reserved + finalized rewards + reclaimed budget, then buyer payments to outstanding escrow + refunds issued + proceeds issued. Check the contract covers available and reserved funds, outstanding escrow and unpaid credits. Keep any excess separate. A credit and a withdrawal are distinct.

## Identity

[Try the comparison](https://usenovera.xyz/earn/identity) with two testnet accounts you control. Consent, sign a comparison message with A, switch to B in the same tab, then sign within five minutes. Reject any payment prompt. Each challenge binds an address, origin, purpose and comparison nonce. Both signatures are required. The endpoint rejects a repeated address, used proofs, supplied identity fields and unrelated challenges. It returns statuses, relation and time. There is no wallet session, order or payment from this check.

[The resolver](../apps/api/src/identity/hub.ts) converts the signer to the Hub account representation, checks the round trip, queries the bound sub-account and cross-checks active status, main account and DID in both directions. Conversion alone proves nothing. [The SDK](https://docs.mec.me/docs/development-guides/developer-guide/js-sdk/) and [Hub schema](https://github.com/openmetaearth/me-hub/blob/main/proto/metaearth/did/did.proto) describe a main account and a derived sub-account. That pair can represent the same key. We could not establish support for two independent EVM keys attached to a single active ID. [Hub’s CosmWasm query path](https://github.com/openmetaearth/me-hub/blob/main/app/keepers/wasm_me_query.go) is a separate contract environment. It does not establish an EVM identity precompile.

Two fresh test keys on the public site returned missing / missing and an unverified relation. The public checkout uses the explicitly selected wallet policy. It cannot silently switch to an ID policy. Distinct wallets can qualify separately.

**One reward per ME ID has run live.** `pnpm verify:me-id` checks 14 transactions and confirms that the shop, buyer and both referrers have active ME IDs linked to their wallets. The IDs are simulated testnet IDs from the [ME faucet](https://www.mec.me/en-US/faucet), so they do not show that four different people took part. **Two wallets sharing one ME ID remains unproven on ME Hub.** An ID binds one EVM wallet there. Refusals for a missing ID and for a shared ID are covered by local tests.

ME JS SDK 1.0.1 signs Hub transactions for `me-chain`. The testnet is `mechain_400-1` and rejects them. [The run](../apps/api/scripts/me/identity-run.ts) signs wallet links with the testnet chain ID.

In the separate identity mode, [Novera](../apps/api/src/identity/policy.ts) resolves all parties, prevents self-referral, checks enrollment and creates a merchant-specific keyed tag. The application attests to that tag. The contract verifies the permit, locks the tag and enforces payout. A compromised issuer, changed registration, multiple IDs or cooperating people remain risks. A previously signed permit can remain valid until its deadline. Failed or inconsistent lookups stop new ID quotes. Existing orders retain contract exits. No raw ID goes in the permit. Wallet activity is public, tags can correlate a buyer within a shop, and the network provider can see lookups.

## Policy challenge

Run `pnpm check:policies`. [The script](../apps/api/scripts/check-policies.ts) deploys both policies on Anvil with a controlled shared ID. It prepares two signed quotes before either payment, then calls the contract directly with distinct signing keys. [The expected output](../apps/api/scripts/me/policy-check.json) drives the comparison tab. A failed payment can cost gas.

| Attempt                                   | Offer-only model | Merchant plus wallet | Merchant plus shared ID fixture |
| ----------------------------------------- | ---------------- | -------------------- | ------------------------------- |
| Wallet A pays offer A                     | Reserve          | Reserve              | Reserve                         |
| A tries offer B while A is pending        | Allow            | Reject               | Reject                          |
| Wallet B tries offer B while A is pending | Allow            | Allow                | Revert                          |
| Clear the extra order, refund A           | Release          | Release              | Release                         |
| B pays and keeps offer B                  | Consume B        | Consume wallet B     | Consume shared tag              |
| A retries offer A                         | Allow            | Allow                | Reject                          |
| A visits another merchant                 | Allow            | Allow                | Allow                           |

Rows with different attempts start from the same stated checkpoint. The first column is a model. The two-wallet run, same-wallet history and independent merchant test supply different parts of the comparison. A database unique constraint can enforce the same limit inside one service. Public escrow, direct contract checks and independent withdrawal reconstruction are the added properties here. The seller must still cooperate for a post-pickup refund. A returning buyer can lose the promotional path even when shopping legitimately. There is no general direct-sale fallback.

## Reproduction matrix

| Case   | Reproduction and boundary                                                                                                                                                                                                                                                                                         |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T01    | [Signed comparison](../apps/api/src/routes/comparison.ts). Missing-link path live. Positive two-key result outstanding.                                                                                                                                                                                           |
| T02–04 | [Resolver tests](../apps/api/tests/identity.test.ts), [nonce tests](../apps/api/tests/comparison.test.ts), [permit tests](../packages/contracts/test/PermitVerifier.t.sol) and `pnpm check:identity-checkout`. Positive linked identities are fixtures in these tests. `pnpm verify:me-id` covers four live ones. |
| T05–07 | `pnpm check:identity-checkout` races two valid permits for the merchant lock and final slot and checks a different merchant on local Anvil.                                                                                                                                                                       |
| T08–11 | `pnpm contracts:test` exercises deadlines, close and reclaim, rejected recipients and reentrancy. [Order book](../packages/contracts/test/OrderBook.t.sol) and [settlement](../packages/contracts/test/NoveraSettlement.t.sol).                                                                                   |
| T12    | `pnpm check:me-funding` and `pnpm check:checkout` exercise lost responses, replaced transactions, local chain rollback and recovery. Real chain reorganization was not induced.                                                                                                                                   |
| T13    | `pnpm check:browser-session`, `pnpm check:browser-checkout`, `pnpm check:storefront` and `pnpm check:browser-replay`. Browser emulation, retry and account switching. Physical-device acceptance still needed.                                                                                                    |
| T14    | Strict payloads, no raw identity in the fixture database, public receipt validation, scoped evidence and ignored local state. No independent privacy audit.                                                                                                                                                       |
| T15    | Foundry fuzz cases in [reward accounting](../packages/contracts/test/RewardLedger.t.sol) and settlement, plus [receipt reconstruction](../apps/api/scripts/me/verify-browser.ts).                                                                                                                                 |
| T16    | [Root instructions](../README.md) and [public verifier](../apps/api/scripts/me/verify-public.ts). A second human reviewer remains useful for setup and availability.                                                                                                                                              |

The product still needs an independent merchant and buyer cohort, physical-device testing and evidence that sellers will repeat the offer after paying costs. No customer or revenue figures are claimed.
