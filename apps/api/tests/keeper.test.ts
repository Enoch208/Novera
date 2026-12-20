import { expect, it } from "vitest";
import { getAddress, toHex, zeroAddress } from "viem";
import { keeperDeployment, keeperAccount } from "../scripts/me/finalization.ts";
import { recordedDeployment } from "../src/ledger/hub.ts";

const env = {
  NOVERA_SETTLEMENT_ADDRESS: getAddress(toHex(1, { size: 20 })),
  NOVERA_PERMIT_SIGNER_ADDRESS: getAddress(toHex(2, { size: 20 })),
  NOVERA_ELIGIBILITY_MODE: "meId",
  NOVERA_DEPLOYMENT_TX: toHex(3, { size: 32 }),
  NOVERA_RUNTIME_CODE_HASH: toHex(4, { size: 32 }),
  NOVERA_DEPLOYMENT_BLOCK: "100",
};
it("keeps the recorded deployment as the unconfigured read target", () => {
  expect(keeperDeployment({})).toEqual({
    mode: "wallet",
    expectedMode: 0,
    pin: recordedDeployment(),
  });
});
it("uses the public configuration of a separate ME ID deployment", () => {
  expect(keeperDeployment(env)).toEqual({
    mode: "meId",
    expectedMode: 1,
    pin: {
      contract: env.NOVERA_SETTLEMENT_ADDRESS,
      signer: env.NOVERA_PERMIT_SIGNER_ADDRESS,
      deployment: env.NOVERA_DEPLOYMENT_TX,
      codeHash: env.NOVERA_RUNTIME_CODE_HASH,
      deploymentBlock: "100",
    },
  });
});
it.each([
  { NOVERA_SETTLEMENT_ADDRESS: undefined },
  { NOVERA_SETTLEMENT_ADDRESS: zeroAddress },
  { NOVERA_PERMIT_SIGNER_ADDRESS: undefined },
  { NOVERA_DEPLOYMENT_TX: undefined },
  { NOVERA_RUNTIME_CODE_HASH: undefined },
  { NOVERA_DEPLOYMENT_BLOCK: "0" },
  { NOVERA_ELIGIBILITY_MODE: "unknown" },
  { NOVERA_SETTLEMENT_ADDRESS: recordedDeployment().contract },
])("rejects incomplete or conflicting configured targets (%#)", (change) => {
  expect(() => keeperDeployment({ ...env, ...change })).toThrow();
});
it("will not broadcast from the API key environment", () => {
  const isolated = { NOVERA_TESTNET_KEEPER_KEY: toHex(1, { size: 32 }) };
  expect(() => keeperAccount({})).toThrow();
  expect(() => keeperAccount({ ...isolated, NOVERA_PERMIT_SIGNER_KEY: "present" })).toThrow();
  expect(() => keeperAccount({ ...isolated, NOVERA_ME_ID_KEY_V1: "present" })).toThrow();
  expect(keeperAccount(isolated).address).not.toBe(zeroAddress);
});
