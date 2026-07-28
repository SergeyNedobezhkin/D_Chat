import { requireViewer } from "@/lib/server/auth";
import { joinCall } from "@/lib/server/calls";
import {
  apiErrorResponse,
  apiJson,
  requireSameOriginMutation,
  requestIdFor,
} from "@/lib/server/http";
import { ensureD1Schema } from "@/lib/server/schema-init";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ callId: string }> };

export async function POST(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    requireSameOriginMutation(request);
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    const { callId } = await context.params;
    const result = await joinCall(viewer, callId, requestId);
    return apiJson({ requestId, ...result });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
