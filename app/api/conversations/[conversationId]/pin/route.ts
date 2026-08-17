import { requireViewer } from "@/lib/server/auth";
import {
  getConversationPin,
  pinConversationMessage,
  unpinConversationMessage,
} from "@/lib/server/conversation-pins";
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

export async function GET(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    const { conversationId } = await context.params;
    const pin = await getConversationPin(viewer, conversationId);
    return apiJson({ requestId, conversationId, pin });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}

export async function PUT(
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
    const pin = await pinConversationMessage(
      viewer,
      conversationId,
      messageId,
      requestId,
    );
    return apiJson({ requestId, conversationId, pin });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}

export async function DELETE(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    requireSameOriginMutation(request);
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    const { conversationId } = await context.params;
    await unpinConversationMessage(viewer, conversationId, requestId);
    return apiJson({ requestId, conversationId, pin: null });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
