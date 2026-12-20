import { hubConfirmations } from "../ledger/sync.ts";
import { identityPolicy } from "../identity/policy.ts";
import { hubBlockOne } from "../../scripts/me/network.ts";
import { deploymentLedger, deploymentPin } from "../ledger/hub.ts";
import { stateFile } from "../state.ts";
import { eligibilityMode, evmUnitsPerUmec, metaEarthTestnetConfig } from "@novera/protocol";
import { getAddress, http, isAddress, isHex, zeroAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { settlementReader } from "./chain.ts";
import { createCheckout } from "./service.ts";

export function configuredCheckout(webOrigin: string, env: NodeJS.ProcessEnv) {
  const { NOVERA_SETTLEMENT_ADDRESS: contract, NOVERA_PERMIT_SIGNER_KEY: key } = env;
  if (!contract && !key) return;
  if (
    !contract ||
    !isAddress(contract) ||
    contract === zeroAddress ||
    !isHex(key) ||
    key.length !== 66
  ) {
    throw new RangeError("Configure both the settlement address and permit signer.");
  }
  const profile = env.NOVERA_ELIGIBILITY_MODE ?? "wallet";
  if (profile !== "wallet" && profile !== "meId")
    throw new RangeError("Unsupported settlement mode.");
  const tagKey = env.NOVERA_ME_ID_KEY_V1;
  if (tagKey !== undefined && (!isHex(tagKey) || tagKey.toLowerCase() === key.toLowerCase()))
    throw new RangeError("Use a separate ME ID key.");
  const address = getAddress(contract);
  const { evmRpcUrl } = metaEarthTestnetConfig(env.ME_EVM_RPC_URL);
  const rpcOptions = {
    retryCount: 0,
    timeout: 5_000,
    fetchOptions: { redirect: "error" },
  } as const;
  const transport = http(evmRpcUrl, rpcOptions);
  // Batch only the snapshot reads. Transaction submission and verification keep their transports.
  const snapshots = http(evmRpcUrl, { ...rpcOptions, batch: { batchSize: 10, wait: 0 } });
  let signer;
  try {
    signer = privateKeyToAccount(key);
  } catch {
    throw new RangeError("Invalid permit signer.");
  }
  const policy = eligibilityMode[profile];
  const pin = deploymentPin(env, address, signer.address, policy);
  return createCheckout({
    address,
    signer,
    webOrigin,
    transport,
    quantum: evmUnitsPerUmec,
    confirmations: hubConfirmations,
    ledger: deploymentLedger(pin, transport, policy),
    ...(profile === "meId" ? { identity: identityPolicy(address, tagKey) } : {}),
    path: stateFile("checkout.sqlite"),
    read: settlementReader(snapshots, address, signer.address, policy, {
      checkpoint: hubBlockOne,
      codeHash: pin.codeHash,
    }),
  });
}
