import { requireViewer } from "@/lib/server/auth";
import { createConversation } from "@/lib/server/conversation-mutations";
import {
  apiErrorResponse,
  apiJson,
  readJsonObject,
  requireSameOriginMutation,
  requestIdFor,
} from "@/lib/server/http";
import { ensureD1Schema } from "@/lib/server/schema-init";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    requireSameOriginMutation(request);
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    const input = await readJsonObject(request);
    const result = await createConversation(viewer, input, requestId);

    return apiJson(
      {
        requestId,
        conversation: result.conversation,
        outboxEventId: result.outboxEventId,
        deduplicated: result.deduplicated,
      },
      { status: result.deduplicated ? 200 : 201 },
    );
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
