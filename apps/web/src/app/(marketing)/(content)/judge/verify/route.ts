import { verifyRun } from "@/lib/settlement/reader";
import { record } from "@/lib/settlement/record";

export async function GET() {
  const result = await verifyRun(record);
  return Response.json(result, {
    status: "observed" in result ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
