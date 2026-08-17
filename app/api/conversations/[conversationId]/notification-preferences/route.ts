import { requireViewer } from "@/lib/server/auth";
import {
  apiErrorResponse,
  apiJson,
  readJsonObject,
  requireSameOriginMutation,
  requestIdFor,
} from "@/lib/server/http";
import {
  loadConversationNotificationPreferences,
  resetConversationNotificationPreferences,
  updateConversationNotificationPreferences,
} from "@/lib/server/notifications";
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
    return apiJson({
      requestId,
      preferences: await loadConversationNotificationPreferences(
        viewer,
        conversationId,
      ),
    });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}

export async function PATCH(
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
    return apiJson({
      requestId,
      preferences: await updateConversationNotificationPreferences(
        viewer,
        conversationId,
        input,
        requestId,
      ),
    });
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
    return apiJson({
      requestId,
      preferences: await resetConversationNotificationPreferences(
        viewer,
        conversationId,
        requestId,
      ),
    });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
