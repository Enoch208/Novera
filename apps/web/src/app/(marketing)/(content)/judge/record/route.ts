import { record } from "@/lib/settlement/record";

export const dynamic = "force-static";
export function GET() {
  return Response.json(record, {
    headers: { "Content-Disposition": 'attachment; filename="novera-me-testnet.json"' },
  });
}
