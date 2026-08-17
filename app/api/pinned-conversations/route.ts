import { requireViewer } from "@/lib/server/auth";
import {
  listPinnedConversationIds,
  replacePinnedConversationIds,
} from "@/lib/server/pinned-conversations";
import {
  apiErrorResponse,
  apiJson,
  readJsonObject,
  requireSameOriginMutation,
  requestIdFor,
} from "@/lib/server/http";
import { ensureD1Schema } from "@/lib/server/schema-init";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    const pinnedConversationIds = await listPinnedConversationIds(viewer);
    return apiJson({ requestId, pinnedConversationIds });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}

export async function PUT(request: Request): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    requireSameOriginMutation(request);
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    const input = await readJsonObject(request);
    const pinnedConversationIds = await replacePinnedConversationIds(
      viewer,
      input.conversationIds,
      requestId,
    );
    return apiJson({ requestId, pinnedConversationIds });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
