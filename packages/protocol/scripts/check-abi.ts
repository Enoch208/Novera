import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { parseAbi, type Abi, type AbiParameter } from "viem";
import { checkoutAbi, settlementEvents } from "../src/index.ts";

const out = new URL("../../contracts/out/", import.meta.url);
const { abi } = JSON.parse(
  await readFile(new URL("NoveraSettlement.sol/NoveraSettlement.json", out), "utf8"),
) as { abi: Abi };
const expected = [
  ...checkoutAbi,
  ...settlementEvents,
  ...parseAbi([
    "event CampaignEnded(bytes32 indexed campaignId, address indexed actor)",
    "function rewardLiability() view returns (uint256)",
    "function creditLiability() view returns (uint256)",
    "function paymentEscrow() view returns (uint256)",
  ]),
];

function params(items: readonly AbiParameter[], named: boolean): unknown {
  return items.map((p) => ({
    type: p.type,
    name: named ? p.name : undefined,
    indexed: "indexed" in p && p.indexed === true,
    components: "components" in p ? params(p.components, true) : undefined,
  }));
}
const generated = expected.map((item) => {
  const compiled = abi.find((a) => "name" in a && a.name === item.name && a.type === item.type);
  assert(compiled && (compiled.type === "function" || compiled.type === "event"), item.name);
  assert.deepEqual(
    params(compiled.inputs, item.type === "event"),
    params(item.inputs, item.type === "event"),
    item.name + " inputs",
  );
  if (item.type === "function") {
    assert(compiled.type === "function");
    assert.equal(compiled.stateMutability, item.stateMutability, item.name);
    assert.deepEqual(
      params(compiled.outputs, false),
      params(item.outputs, false),
      item.name + " outputs",
    );
  }
  return compiled;
});
await writeFile(
  new URL("NoveraSettlement.abi.json", out),
  JSON.stringify(generated, null, 2) + "\n",
);
console.log("Verified and exported " + generated.length + " settlement calls and events.");
