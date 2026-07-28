import { parseListLimit, requireAdmin } from "@/lib/server/admin";
import { requireViewer } from "@/lib/server/auth";
import {
  apiErrorResponse,
  apiJson,
  readJsonObject,
  requireSameOriginMutation,
  requestIdFor,
} from "@/lib/server/http";
import {
  issueInvitation,
  listInvitations,
} from "@/lib/server/invitations";
import { ensureD1Schema } from "@/lib/server/schema-init";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    requireAdmin(viewer);
    const url = new URL(request.url);
    const page = await listInvitations(viewer, {
      status: url.searchParams.get("status"),
      query: url.searchParams.get("q") ?? "",
      cursor: url.searchParams.get("cursor"),
      limit: parseListLimit(url.searchParams.get("limit")),
      administrative: true,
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
    requireAdmin(viewer);
    const input = await readJsonObject(request);
    const result = await issueInvitation(
      viewer,
      input,
      request,
      requestId,
      { administrative: true },
    );
    return apiJson({ requestId, ...result }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
