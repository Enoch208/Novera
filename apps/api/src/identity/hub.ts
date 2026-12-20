import { isAddressEqual, type Address } from "viem";
import { z } from "zod";

// Keep the SDK server-side. No identity, public key or provider payload leaves this module.
type Hub = {
  wallet: {
    convert0xToMeAddress(value: string): string;
    convertMeTo0xAddress(value: string): string;
  };
  identity: {
    getMeIdBySubAccount(value: string, layer: "hub"): Promise<unknown>;
    getMeIdByDid(value: string, layer: "hub"): Promise<unknown>;
    getMeIdByAddress(value: string, layer: "hub"): Promise<unknown>;
  };
};
const account = z.string().regex(/^me1[0-9a-z]{38}$/);
const linked = z.object({
  hasMeId: z.literal(true),
  info: z.object({
    did: z
      .string()
      .min(1)
      .max(512)
      .refine((v) => v.trim() === v && !/\p{Cc}/u.test(v)),
    address: account,
    subAccount: account,
  }),
});
const record = z.union([linked, z.object({ hasMeId: z.literal(false), info: z.null() })]);
export type Eligibility = "linked" | "missing" | "mismatch" | "malformed" | "unavailable";
export type Lookup = (wallet: Address) => Promise<Eligibility>;

async function connect(): Promise<Hub> {
  const { MetaEarthSDK } = await import("meta-earth-js-sdk");
  const sdk = new MetaEarthSDK({
    config: { network: "testnet", layer: "hub", debug: false, timeout: 4000 },
  });
  await sdk.initialize();
  if (sdk.getConfig().network !== "testnet" || sdk.getConfig().layer !== "hub")
    throw Error("Wrong identity network");
  return sdk;
}

export function hubLookup(open: () => Promise<Hub> = connect, timeout = 8000): Lookup {
  return async (signer) => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function resolve(): Promise<Eligibility> {
      const { wallet, identity } = await open();
      const sub = account.parse(wallet.convert0xToMeAddress(signer));
      if (!isAddressEqual(wallet.convertMeTo0xAddress(sub) as Address, signer)) return "mismatch";
      controller.signal.throwIfAborted();
      const link = record.parse(await identity.getMeIdBySubAccount(sub, "hub"));
      if (!link.hasMeId) return "missing";
      const { did, address, subAccount } = link.info;
      if (
        subAccount !== sub ||
        wallet.convert0xToMeAddress(wallet.convertMeTo0xAddress(address)) !== address
      )
        return "mismatch";
      controller.signal.throwIfAborted();
      const checks = await Promise.all([
        identity.getMeIdByDid(did, "hub"),
        identity.getMeIdByAddress(address, "hub"),
      ]);
      for (const raw of checks) {
        const result = record.parse(raw);
        if (
          !result.hasMeId ||
          result.info.did !== did ||
          result.info.address !== address ||
          result.info.subAccount !== sub
        )
          return "mismatch";
      }
      return "linked";
    }
    try {
      return await Promise.race([
        resolve(),
        new Promise<Eligibility>((done) => {
          timer = setTimeout(() => {
            controller.abort();
            done("unavailable");
          }, timeout);
        }),
      ]);
    } catch (error) {
      return error instanceof z.ZodError ? "malformed" : "unavailable";
    } finally {
      clearTimeout(timer);
    }
  };
}
