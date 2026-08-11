import { requireViewer } from "@/lib/server/auth";
import {
  addConversationMember,
  removeConversationMember,
} from "@/lib/server/conversation-mutations";
import {
  apiErrorResponse,
  apiJson,
  readJsonObject,
  requireSameOriginMutation,
  requestIdFor,
} from "@/lib/server/http";
import { ensureD1Schema } from "@/lib/server/schema-init";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ conversationId: string }> },
): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    requireSameOriginMutation(request);
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    const { conversationId } = await context.params;
    const input = await readJsonObject(request);
    const result = await addConversationMember(
      viewer,
      conversationId,
      input,
      requestId,
    );

    return apiJson(
      {
        requestId,
        conversation: result.conversation,
        member: result.member,
        deduplicated: result.deduplicated,
      },
      { status: result.deduplicated ? 200 : 201 },
    );
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}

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
    const userId = new URL(request.url).searchParams.get("userId") ?? "";
    const conversation = await removeConversationMember(
      viewer,
      conversationId,
      userId,
      requestId,
    );
    return apiJson({ requestId, conversation, removed: true });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
