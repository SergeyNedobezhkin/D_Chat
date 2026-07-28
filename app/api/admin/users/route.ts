import {
  listAdminUsers,
  parseListLimit,
} from "@/lib/server/admin";
import { requireViewer } from "@/lib/server/auth";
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
    const result = await listAdminUsers(viewer, {
      query: url.searchParams.get("q") ?? "",
      status: url.searchParams.get("status"),
      role: url.searchParams.get("role"),
      cursor: url.searchParams.get("cursor"),
      limit: parseListLimit(url.searchParams.get("limit")),
    });
    return apiJson({ requestId, ...result });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
