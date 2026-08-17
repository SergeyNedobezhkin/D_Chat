import { requireViewer } from "@/lib/server/auth";
import { listCallHistory } from "@/lib/server/call-history";
import {
  apiErrorResponse,
  apiJson,
  requestIdFor,
} from "@/lib/server/http";
import { ensureD1Schema } from "@/lib/server/schema-init";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    const url = new URL(request.url);
    const rawLimit = url.searchParams.get("limit");
    const page = await listCallHistory(viewer, {
      cursor: url.searchParams.get("cursor"),
      limit: rawLimit === null ? undefined : Number(rawLimit),
      direction: url.searchParams.get("direction"),
      outcome: url.searchParams.get("outcome"),
    });
    return apiJson({ requestId, ...page });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
