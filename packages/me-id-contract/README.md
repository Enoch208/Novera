# ME ID reward contract

A CosmWasm contract for ME Hub that pays one first-order referral reward per ME ID at each shop. It reads ME ID from the chain, so no Novera server or signer is involved.

1. **Create an offer.** A shop with an active ME ID attaches a budget that is a whole number of rewards.
2. **Buy.** The buyer attaches the price and names the referrer. The contract queries `/metaearth.did.Query/Did` for both accounts. Each needs an active ME ID at the offer's level, and they must be different IDs. The payment is held and one reward is set aside.
3. **Return.** Inside the window the buyer can take the price back. The reward returns to the budget and the ME ID can be used again.
4. **Settle.** After the window anyone can settle. The shop receives the price and the referrer receives the reward.
5. **Close.** The shop stops new orders and takes back only the rewards that are not set aside.

A failed identity lookup is treated as no ME ID. An order is stored under the shop and the ME ID, so a new wallet or a new offer does not reset it. The contract has no admin and no owner functions.

## Check it

```sh
pnpm test:me-id-contract     # contract tests, needs Rust
pnpm verify:me-id-contract   # compares the live run and contract code with ME Hub
```

`build.sh` rebuilds the file in `artifacts/`. It needs the `wasm32-unknown-unknown` Rust target and `wasm-opt` from Binaryen.

## Limits

The public checkout does not use this contract yet. There is no pickup step, only the buyer can return an order, and identity is checked at purchase, not again at settlement. It has not had an outside audit. The recorded run used our own test accounts and simulated testnet IDs from the ME faucet.
