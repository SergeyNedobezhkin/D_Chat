import { requireViewer } from "@/lib/server/auth";
import { relayCallSignal } from "@/lib/server/calls";
import {
  apiErrorResponse,
  apiJson,
  readJsonObject,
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
    const input = await readJsonObject(request);
    const result = await relayCallSignal(
      viewer,
      callId,
      input,
      requestId,
    );
    return apiJson({ requestId, ...result }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
