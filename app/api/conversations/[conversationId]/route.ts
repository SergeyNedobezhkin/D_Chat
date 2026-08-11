import { requireViewer } from "@/lib/server/auth";
import { deleteConversation } from "@/lib/server/conversation-mutations";
import {
  apiErrorResponse,
  apiJson,
  requireSameOriginMutation,
  requestIdFor,
} from "@/lib/server/http";
import { ensureD1Schema } from "@/lib/server/schema-init";

export const dynamic = "force-dynamic";

export async function DELETE(
  request: Request,
  context: { params: Promise<{ conversationId: string }> },
): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    requireSameOriginMutation(request);
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    const { conversationId } = await context.params;
    const result = await deleteConversation(viewer, conversationId, requestId);
    return apiJson({ requestId, ...result, deleted: true });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
