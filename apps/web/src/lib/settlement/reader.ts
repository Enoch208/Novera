import { readPublicReceiptV1, referralCode, type PublicReceiptV1 } from "@novera/protocol";
import { isDeepStrictEqual } from "node:util";
import { getAddress } from "viem";
import { z } from "zod";
import type { RecordData } from "./replay";

const units = z.string().regex(/^\d{1,78}$/);
const observed = z.object({
  currentBlock: units,
  currentBalanceEvm: units,
  checkedAt: z.iso.datetime(),
});
export type Verification =
  | { status: "verified" | "reconstructed"; observed: z.infer<typeof observed> }
  | { status: "mismatch" | "unavailable" };
export type SharedProof =
  { status: "ok"; receipt: PublicReceiptV1 } | { status: "missing" | "unavailable" | "invalid" };

const result = z.object({
  status: z.enum(["verified", "reconstructed"]),
  contract: z.string(),
  chainId: z.number(),
  network: z.string(),
  mode: z.string(),
  observed,
  historical: z.object({
    basis: z.enum(["archive", "reconstructed"]),
    endBlock: units,
    verifiedTransactions: z.number(),
    receipts: z.array(z.unknown()),
    availableUmec: z.array(units),
    heldUmec: units,
  }),
  transactions: z.array(z.object({ hash: z.string(), step: z.string() })),
});

// Never forward browser headers, wallet sessions or upstream error text.
export function apiUrl(path: string) {
  const origin = new URL(process.env.NOVERA_API_ORIGIN ?? "http://127.0.0.1:8740");
  if (
    origin.protocol !== "https:" &&
    !(origin.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname))
  )
    throw Error("Invalid public API origin");
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\"))
    throw Error("Invalid API path");
  return new URL(path, origin.origin);
}

export async function read(path: string, timeout: number) {
  return fetch(apiUrl(path), {
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(timeout),
  });
}
export async function verifyRun(record: RecordData): Promise<Verification> {
  try {
    const response = await read("/judge", 55000);
    if (!response.ok) {
      const reason = z.object({ status: z.literal("mismatch") }).safeParse(await response.json());
      return { status: reason.success ? "mismatch" : "unavailable" };
    }
    const data = result.parse(await response.json());
    const { historical, observed, status } = data;
    if (
      data.contract !== record.contract ||
      data.chainId !== record.chainId ||
      data.mode !== record.mode ||
      data.network !== record.network ||
      historical.endBlock !== record.endBlock ||
      historical.verifiedTransactions !== record.transactions.length ||
      !isDeepStrictEqual(
        data.transactions,
        record.transactions.map(({ step, hash }) => ({ step, hash })),
      ) ||
      !isDeepStrictEqual(historical.receipts, record.receipts) ||
      !isDeepStrictEqual(historical.availableUmec, record.availableUmec) ||
      historical.heldUmec !== record.heldUmec ||
      (status === "verified") !== (historical.basis === "archive")
    )
      return { status: "mismatch" };
    const age = Date.now() - Date.parse(observed.checkedAt);
    if (age > 90000 || age < -30000 || BigInt(observed.currentBlock) < BigInt(record.endBlock))
      return { status: "unavailable" };
    return { status, observed };
  } catch {
    return { status: "unavailable" };
  }
}

export async function sharedProof(id: string, pinned: string): Promise<SharedProof> {
  if (!referralCode.safeParse(id).success) return { status: "missing" };
  try {
    const response = await read("/proof/" + id, 12000);
    if (response.status === 404) return { status: "missing" };
    if (!response.ok) return { status: "unavailable" };
    try {
      const receipt = readPublicReceiptV1(await response.json(), getAddress(pinned));
      if (!receipt.confirmedThrough || !receipt.requiredConfirmations) return { status: "invalid" };
      return { status: "ok", receipt };
    } catch {
      return { status: "invalid" };
    }
  } catch {
    return { status: "unavailable" };
  }
}
