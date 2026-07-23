import { requireViewer } from "@/lib/server/auth";
import {
  apiErrorResponse,
  apiJson,
  readJsonObject,
  requireSameOriginMutation,
  requestIdFor,
} from "@/lib/server/http";
import { toggleMessageReaction } from "@/lib/server/reactions";
import { ensureD1Schema } from "@/lib/server/schema-init";

export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{
    conversationId: string;
    messageId: string;
  }>;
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
    const { conversationId, messageId } = await context.params;
    const input = await readJsonObject(request);
    const result = await toggleMessageReaction(
      viewer,
      conversationId,
      messageId,
      input,
      requestId,
    );

    return apiJson(
      {
        requestId,
        conversationId,
        messageId,
        reactions: result.reactions,
        changed: result.changed,
        active: result.active,
        deduplicated: result.deduplicated,
        outboxEventId: result.outboxEventId,
      },
      { status: result.changed ? 201 : 200 },
    );
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
