import recording from "@/components/landing/screens/recording.json";
export const dynamic = "force-static";
export function GET() {
  return Response.json(recording, {
    headers: { "Content-Disposition": 'attachment; filename="novera-local-sale.json"' },
  });
}
