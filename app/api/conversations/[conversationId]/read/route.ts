import { requireViewer } from "@/lib/server/auth";
import { markConversationRead } from "@/lib/server/chat";
import {
  apiErrorResponse,
  apiJson,
  readJsonObject,
  requireSameOriginMutation,
  requestIdFor,
  requiredString,
} from "@/lib/server/http";
import { ensureD1Schema } from "@/lib/server/schema-init";

export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ conversationId: string }>;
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
    const { conversationId } = await context.params;
    const input = await readJsonObject(request);
    const messageId = requiredString(input.messageId, "messageId", {
      min: 1,
      max: 100,
    });
    const result = await markConversationRead(
      viewer,
      conversationId,
      messageId,
      requestId,
    );

    return apiJson({
      requestId,
      cursor: result.cursor,
      conversationId,
      messageId,
      readCount: result.readCount,
    });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
