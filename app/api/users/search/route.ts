import { requireViewer } from "@/lib/server/auth";
import { searchTenantUsers } from "@/lib/server/directory";
import {
  ApiError,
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
    const query = url.searchParams.get("q") ?? "";
    const rawLimit = url.searchParams.get("limit");
    const limit = rawLimit === null ? 20 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      throw new ApiError(
        400,
        "INVALID_LIMIT",
        "limit must be an integer between 1 and 50.",
      );
    }
    const users = await searchTenantUsers(viewer, query, limit);
    return apiJson({ requestId, cursor: null, users });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
