import { getD1Binding } from "@/db";
import { ensureD1Schema } from "@/lib/server/schema-init";

export const dynamic = "force-dynamic";

// A readiness check, not merely a check that the Node process is alive.
// Keep the public response minimal: no configuration, identities or SQL errors.
export async function GET(): Promise<Response> {
  try {
    await ensureD1Schema();
    const row = await getD1Binding().prepare("SELECT 1 AS ready").first<{ ready: number }>();
    if (row?.ready !== 1) throw new Error("Database is not ready");
    return Response.json({ status: "ok" }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ status: "unavailable" }, {
      status: 503, headers: { "Cache-Control": "no-store" },
    });
  }
}
