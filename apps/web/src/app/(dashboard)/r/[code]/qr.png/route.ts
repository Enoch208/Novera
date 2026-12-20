import { referralCode } from "@novera/protocol";
import { apiUrl } from "@/lib/settlement/reader";
import { getDeployment } from "@/lib/settlement/offers-server";

export async function GET(req: Request, ctx: { params: Promise<{ code: string }> }) {
  const { code } = await ctx.params;
  if (!referralCode.safeParse(code).success) return new Response(null, { status: 404 });
  try {
    const app = await getDeployment();
    if (!app || new URL(app.origin).host !== req.headers.get("host"))
      return new Response(null, { status: 503 });
    const res = await fetch(apiUrl("/r/" + code + "/qr.png"), {
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok || res.headers.get("content-type") !== "image/png")
      return new Response(null, { status: res.status === 404 ? 404 : 503 });
    return new Response(res.body, {
      headers: {
        "Cache-Control": "private, no-store",
        "Content-Type": "image/png",
        "Content-Disposition": 'inline; filename="novera-referral.png"',
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
      },
    });
  } catch {
    return new Response(null, { status: 503 });
  }
}
