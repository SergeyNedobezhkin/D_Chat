import { requireViewer } from "@/lib/server/auth";
import {
  apiErrorResponse,
  apiJson,
  readJsonObject,
  requireSameOriginMutation,
  requestIdFor,
} from "@/lib/server/http";
import { reportMessage } from "@/lib/server/moderation";
import { ensureD1Schema } from "@/lib/server/schema-init";

export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ messageId: string }>;
};

export async function POST(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    requireSameOriginMutation(request);
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    const { messageId } = await context.params;
    const input = await readJsonObject(request);
    const result = await reportMessage(viewer, messageId, input, requestId);
    return apiJson(
      { requestId, ...result },
      { status: result.deduplicated ? 200 : 201 },
    );
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
