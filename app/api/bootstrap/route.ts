import { requireViewer } from "@/lib/server/auth";
import { loadWorkspace } from "@/lib/server/chat";
import {
  bootstrapDemo,
  isDemoBootstrapEnabled,
} from "@/lib/server/demo";
import {
  apiErrorResponse,
  apiJson,
  requestIdFor,
} from "@/lib/server/http";
import { ensureD1Schema } from "@/lib/server/schema-init";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    await ensureD1Schema();
    const demo = isDemoBootstrapEnabled()
      ? await bootstrapDemo(request)
      : null;
    const viewer = demo?.viewer ?? (await requireViewer(request));
    const workspace = await loadWorkspace(viewer);

    return apiJson({
      requestId,
      cursor: workspace.cursor,
      conversationPage: workspace.conversationPage,
      demo: demo
        ? {
            enabled: true,
            seeded: demo.seeded,
          }
        : null,
      viewer: workspace.viewer,
      conversations: workspace.conversations,
      messagesByConversation: workspace.messagesByConversation,
    });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
