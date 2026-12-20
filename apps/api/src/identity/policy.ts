import { createHmac } from "node:crypto";
import { metaEarthTestnetId } from "@novera/protocol";
import { hexToBytes, isHex, toHex, type Address, type Hex } from "viem";
import { CheckoutError } from "../checkout/store.ts";
import { hubResolver, type Resolution, type ResolveIdentity } from "./hub.ts";

export type IdentityPolicy = ReturnType<typeof identityPolicy>;
export function identityPolicy(
  contract: Address,
  key: Hex | undefined,
  resolve: ResolveIdentity = hubResolver(),
) {
  if (key !== undefined && (!isHex(key) || key.length !== 66 || BigInt(key) === 0n))
    throw new RangeError("Invalid ME ID tag key.");
  function tag(domain: string, ...fields: string[]) {
    if (!key) throw new CheckoutError(503, "IDENTITY_KEY_UNAVAILABLE");
    const mac = createHmac("sha256", hexToBytes(key));
    const prefix = [
      "Novera",
      "ME Hub",
      "v1",
      String(metaEarthTestnetId),
      contract.toLowerCase(),
      domain,
    ];
    for (const field of [...prefix, ...fields]) {
      const bytes = Buffer.from(field, "utf8");
      const length = Buffer.alloc(4);
      length.writeUInt32BE(bytes.length);
      mac.update(length).update(bytes);
    }
    return toHex(mac.digest());
  }

  async function principal(address: Address, current: boolean) {
    let result: Resolution;
    try {
      result = await resolve(address);
    } catch {
      throw new CheckoutError(503, "ME_ID_UNAVAILABLE");
    }
    if (result.status === "linked" && result.did.trim().length > 0) return result.did;
    // A participant may diagnose their own lookup, never another wallet's record.
    if (current && (result.status === "malformed" || result.status === "linked"))
      throw new CheckoutError(503, "ME_ID_MALFORMED");
    if (result.status === "inactive")
      throw new CheckoutError(
        current ? 403 : 409,
        current ? "ME_ID_INACTIVE" : "ENROLLMENT_CHANGED",
      );
    if (result.status === "missing" || result.status === "mismatch") {
      if (!current) throw new CheckoutError(409, "ENROLLMENT_CHANGED");
      throw new CheckoutError(
        403,
        result.status === "missing" ? "ME_ID_MISSING" : "ME_ID_MISMATCH",
      );
    }
    throw new CheckoutError(503, "ME_ID_UNAVAILABLE");
  }
  const merchant = (did: string) => tag("merchant", did);
  async function parties(owner: Address, referrer: Address, scope: Hex, buyer?: Address) {
    const [seller, source, customer] = await Promise.all([
      principal(owner, false),
      principal(referrer, !buyer),
      buyer ? principal(buyer, true) : undefined,
    ]);
    if (merchant(seller) !== scope) throw new CheckoutError(409, "ENROLLMENT_CHANGED");
    if (seller === source || seller === customer || source === customer)
      throw new CheckoutError(403, "SELF_REFERRAL");
    return {
      binding: tag("referrer", scope, source),
      buyerTag: customer ? tag("buyer", scope, customer) : undefined,
    };
  }
  return {
    contract,
    pin: () => tag("deployment-key"),
    merchantScope: async (owner: Address) => merchant(await principal(owner, true)),
    enroll: async (owner: Address, referrer: Address, scope: Hex) =>
      (await parties(owner, referrer, scope)).binding,
    quote: async (owner: Address, referrer: Address, buyer: Address, scope: Hex, binding: Hex) => {
      const result = await parties(owner, referrer, scope, buyer);
      if (result.binding !== binding || !result.buyerTag)
        throw new CheckoutError(409, "ENROLLMENT_CHANGED");
      return result.buyerTag;
    },
  };
}
