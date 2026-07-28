import { requireViewer } from "@/lib/server/auth";
import { listCallEvents } from "@/lib/server/calls";
import {
  ApiError,
  apiErrorResponse,
  apiJson,
  requestIdFor,
} from "@/lib/server/http";
import { ensureD1Schema } from "@/lib/server/schema-init";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ callId: string }> };

export async function GET(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    const { callId } = await context.params;
    const url = new URL(request.url);
    const rawLimit = url.searchParams.get("limit");
    const limit = rawLimit === null ? 50 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new ApiError(
        400,
        "INVALID_LIMIT",
        "limit must be an integer between 1 and 100.",
      );
    }
    const page = await listCallEvents(
      viewer,
      callId,
      url.searchParams.get("cursor"),
      limit,
    );
    return apiJson({ requestId, callId, ...page });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
