import { requireViewer } from "@/lib/server/auth";
import {
  issueInvitation,
  listInvitations,
} from "@/lib/server/invitations";
import {
  ApiError,
  apiErrorResponse,
  apiJson,
  readJsonObject,
  requireSameOriginMutation,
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
    const limit = rawLimit === null ? 30 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new ApiError(
        400,
        "INVALID_LIMIT",
        "limit must be an integer between 1 and 100.",
      );
    }
    const page = await listInvitations(viewer, {
      status: url.searchParams.get("status"),
      query: url.searchParams.get("q") ?? "",
      cursor: url.searchParams.get("cursor"),
      limit,
    });
    return apiJson({ requestId, ...page });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}

export async function POST(request: Request): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    requireSameOriginMutation(request);
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    const input = await readJsonObject(request);
    const result = await issueInvitation(
      viewer,
      input,
      request,
      requestId,
    );
    return apiJson({ requestId, ...result }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
