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
    status: z.enum(["DID_STATUS_ACTIVE", "DID_STATUS_INACTIVE"]),
    address: account,
    subAccount: account,
  }),
});
const record = z.union([linked, z.object({ hasMeId: z.literal(false), info: z.null() })]);
export type Eligibility =
  "linked" | "inactive" | "missing" | "mismatch" | "malformed" | "unavailable";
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

export type Resolution =
  { status: "linked"; did: string } | { status: Exclude<Eligibility, "linked"> };
export type ResolveIdentity = (signer: Address) => Promise<Resolution>;

export function hubLookup(open: () => Promise<Hub> = connect, timeout = 8000): Lookup {
  const resolve = hubResolver(open, timeout);
  return async (signer) => (await resolve(signer)).status;
}

// Only the checkout policy receives the canonical identifier. The session
// diagnostic above must never serialize the identity record.
export function hubResolver(open: () => Promise<Hub> = connect, timeout = 8000): ResolveIdentity {
  return async (signer) => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function resolve(): Promise<Resolution> {
      const { wallet, identity } = await open();
      const sub = account.parse(wallet.convert0xToMeAddress(signer));
      if (!isAddressEqual(wallet.convertMeTo0xAddress(sub) as Address, signer))
        return { status: "mismatch" };
      controller.signal.throwIfAborted();
      const link = record.parse(await identity.getMeIdBySubAccount(sub, "hub"));
      if (!link.hasMeId) return { status: "missing" };
      if (link.info.status !== "DID_STATUS_ACTIVE") return { status: "inactive" };
      const { did, address, subAccount } = link.info;
      if (
        subAccount !== sub ||
        wallet.convert0xToMeAddress(wallet.convertMeTo0xAddress(address)) !== address
      )
        return { status: "mismatch" };
      controller.signal.throwIfAborted();
      const checks = await Promise.all([
        identity.getMeIdByDid(did, "hub"),
        identity.getMeIdByAddress(address, "hub"),
      ]);
      for (const raw of checks) {
        const result = record.parse(raw);
        if (
          !result.hasMeId ||
          result.info.status !== "DID_STATUS_ACTIVE" ||
          result.info.did !== did ||
          result.info.address !== address ||
          result.info.subAccount !== sub
        )
          return { status: "mismatch" };
      }
      return { status: "linked", did };
    }
    try {
      return await Promise.race([
        resolve(),
        new Promise<Resolution>((done) => {
          timer = setTimeout(() => {
            controller.abort();
            done({ status: "unavailable" });
          }, timeout);
        }),
      ]);
    } catch (error) {
      return { status: error instanceof z.ZodError ? "malformed" : "unavailable" };
    } finally {
      clearTimeout(timer);
    }
  };
}
