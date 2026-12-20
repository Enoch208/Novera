import { describe, expect, it } from "vitest";
import { getAddress, zeroAddress } from "viem";
import { walletChallengeInput, walletProofInput } from "@novera/protocol";

const account = { address: `0x${"ab".repeat(20)}`, chainId: 400 };
const proof = { ...account, nonce: "ab".repeat(24), signature: `0x${"01".repeat(65)}` };

describe("wallet sign-in inputs", () => {
  it("normalizes the same wallet on both requests", () => {
    const address = getAddress(account.address);
    expect(walletChallengeInput.parse(account).address).toBe(address);
    expect(walletProofInput.parse({ ...proof, address }).address).toBe(address);
  });

  it.each([
    { chainId: 1 },
    { chainId: "400" },
    { address: zeroAddress },
    { address: "0xabc" },
    { address: account.address.replace("a", "A") },
    { message: "Sign this instead." },
    { origin: "https://other.example" },
    { did: "unverified" },
  ])("rejects an invalid account or extra fields (%#)", (invalid) => {
    expect(walletChallengeInput.safeParse({ ...account, ...invalid }).success).toBe(false);
    expect(walletProofInput.safeParse({ ...proof, ...invalid }).success).toBe(false);
  });

  it.each([
    { nonce: "abc" },
    { nonce: "z".repeat(48) },
    { signature: "0x01" },
    { signature: `0x${"zz".repeat(65)}` },
    { signature: `0x${"00".repeat(66)}` },
  ])("rejects malformed proof fields (%#)", (invalid) => {
    expect(walletProofInput.safeParse({ ...proof, ...invalid }).success).toBe(false);
  });
});
