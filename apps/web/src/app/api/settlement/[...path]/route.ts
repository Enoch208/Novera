import { apiUrl } from "@/lib/settlement/reader";
import { getDeployment } from "@/lib/settlement/offers-server";
import type { NextRequest } from "next/server";

const post =
  /^(?:identity\/(?:challenge|compare)|auth\/(?:challenge|verify|session|sign-out)|campaigns\/(?:prepare|0x[\da-fA-F]{64}\/links)|referrals\/[A-Za-z0-9_-]{32}\/activity|orders\/(?:quote|0x[\da-fA-F]{64}\/(?:ready|proof(?:\/revoke)?))|transactions)$/;
const get =
  /^(?:me\/(?:attempts(?:\/(?:fund|pay)(?:\/0x[\da-fA-F]{64})?)?|settlement(?:\.csv)?|links(?:\/0x[\da-fA-F]{64})?|dashboard\/(?:seller|buyer|referrer))|orders\/0x[\da-fA-F]{64}\/history|(?:campaigns|orders|transactions|transactions\/preflight\/(?:fund|pay|confirmPickup|cancel|expirePickup|finalize|refund|withdraw|close|reclaimAvailable))\/0x[\da-fA-F]{64})$/;
const cookie = "__Host-novera_session";
const safeHeaders = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
function fail(status: number, error: string) {
  return Response.json({ error }, { status, headers: safeHeaders });
}

// Restrict the relay to checkout. Only the session cookie and the authenticated
// checkout headers cross the boundary. Public offers use separate wallet-free reads.
async function relay(request: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const path = (await ctx.params).path.join("/");
  const isPost = request.method === "POST";
  const search = request.nextUrl.search;
  if (
    (request.method !== "GET" && !isPost) ||
    (search &&
      !(
        ["me/links", "me/attempts/fund", "me/attempts/pay"].includes(path) &&
        /^\?before=0x[\da-fA-F]{64}$/.test(search)
      )) ||
    !(isPost ? post : get).test(path)
  )
    return fail(404, "UNKNOWN_PATH");
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  if ((site && site !== "same-origin") || (!origin && (isPost || site !== "same-origin")))
    return fail(403, "INVALID_ORIGIN");
  const headers = new Headers({ accept: "application/json" });
  const token = request.cookies.get(cookie)?.value;
  if (!path.startsWith("identity/") && token && /^[a-f0-9]{64}$/.test(token))
    headers.set("cookie", cookie + "=" + token);
  for (const key of ["X-CSRF-Token", "Idempotency-Key", "X-ME-ID-Consent"]) {
    const value = request.headers.get(key);
    if (value) headers.set(key, value);
  }
  try {
    const app = await getDeployment();
    if (!app) return fail(503, "CHECKOUT_UNAVAILABLE");
    const web = new URL(app.origin);
    if (
      (origin !== null && origin !== web.origin) ||
      request.headers.get("host") !== web.host ||
      request.nextUrl.protocol !== web.protocol
    )
      return fail(403, "INVALID_ORIGIN");
    headers.set("Origin", web.origin);
    let body: string | undefined;
    if (isPost) {
      if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") ?? ""))
        return fail(415, "INVALID_REQUEST");
      const length = Number(request.headers.get("content-length"));
      if (!Number.isInteger(length) || length <= 0 || length > 4096)
        return fail(413, "INVALID_REQUEST");
      body = await request.text();
      if (new TextEncoder().encode(body).length > 4096) return fail(413, "INVALID_REQUEST");
      headers.set("content-type", "application/json");
    }
    const response = await fetch(apiUrl("/api/" + path + search), {
      method: request.method,
      headers,
      ...(body ? { body } : {}),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(25000),
    });
    if (path === "me/settlement.csv" && response.ok) {
      if (!response.headers.get("content-type")?.startsWith("text/csv"))
        return fail(503, "CHECKOUT_UNAVAILABLE");
      return new Response(response.body, {
        headers: {
          ...safeHeaders,
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="novera-testnet-campaigns.csv"',
        },
      });
    }
    if (
      response.status !== 204 &&
      !response.headers.get("content-type")?.includes("application/json")
    )
      return fail(503, "CHECKOUT_UNAVAILABLE");
    const outgoing = new Headers(safeHeaders);
    outgoing.set("Content-Type", "application/json");
    const session = response.headers.get("set-cookie");
    if (path.startsWith("auth/") && session?.startsWith(cookie + "="))
      outgoing.set("Set-Cookie", session);
    return new Response(response.body, { status: response.status, headers: outgoing });
  } catch {
    return fail(503, "CHECKOUT_UNAVAILABLE");
  }
}
export { relay as GET, relay as POST };
