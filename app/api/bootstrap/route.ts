import { requireViewer } from "@/lib/server/auth";
import { loadWorkspace } from "@/lib/server/chat";
import { getEffectiveFeatureFlags } from "@/lib/server/feature-access";
import {
  apiErrorResponse,
  apiJson,
  requestIdFor,
} from "@/lib/server/http";
import { ensureD1Schema } from "@/lib/server/schema-init";
import { loadViewerProfile } from "@/lib/server/profile";
import { listPinnedConversationIds } from "@/lib/server/pinned-conversations";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    const pinnedConversationIds = await listPinnedConversationIds(viewer);
    const [workspace, featureFlags, profile] = await Promise.all([
      loadWorkspace(viewer, pinnedConversationIds),
      getEffectiveFeatureFlags(viewer.tenantId),
      loadViewerProfile(viewer),
    ]);

    return apiJson({
      requestId,
      cursor: workspace.cursor,
      conversationPage: workspace.conversationPage,
      viewer: {
        ...workspace.viewer,
        email: viewer.email,
        isAdmin: viewer.role === "owner" || viewer.role === "admin",
      },
      conversations: workspace.conversations,
      messagesByConversation: workspace.messagesByConversation,
      featureFlags,
      profile,
      pinnedConversationIds,
    });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
