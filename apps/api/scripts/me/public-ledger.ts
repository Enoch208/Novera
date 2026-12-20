import { getAddress } from "viem";
import publicHistory from "./public-checkout.json" with { type: "json" };
import { deploymentPin } from "../../src/ledger/hub.ts";
import { reconcile } from "../../src/ledger/sync.ts";
import { chainId, check, hubBlockOne, hubTransport } from "./network.ts";

export { publicHistory };
export function publicLedger(transport = hubTransport()) {
  const { address, signer, hash, block, codeHash, mode } = publicHistory;
  check(publicHistory.chainId === chainId && mode === "wallet", "WRONG_NETWORK");
  const pin = deploymentPin(
    {
      NOVERA_DEPLOYMENT_TX: hash,
      NOVERA_DEPLOYMENT_BLOCK: block,
      NOVERA_RUNTIME_CODE_HASH: codeHash,
    },
    getAddress(address),
    getAddress(signer),
    0,
  );
  return reconcile(
    { pin, expectedMode: 0, checkpoint: hubBlockOne, transport, path: ":memory:" },
    "rebuild",
  );
}
