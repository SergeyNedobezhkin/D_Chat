import { loadWorkspace } from "@/lib/server/chat";
import {
  assertDemoBootstrapEnabled,
  bootstrapDemo,
} from "@/lib/server/demo";
import {
  apiErrorResponse,
  apiJson,
  requireSameOriginMutation,
  requestIdFor,
} from "@/lib/server/http";
import { ensureD1Schema } from "@/lib/server/schema-init";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    requireSameOriginMutation(request);
    assertDemoBootstrapEnabled();
    await ensureD1Schema();
    const { viewer, seeded } = await bootstrapDemo(request);
    const workspace = await loadWorkspace(viewer);

    return apiJson(
      {
        requestId,
        cursor: workspace.cursor,
        conversationPage: workspace.conversationPage,
        seeded,
        viewer: workspace.viewer,
        conversations: workspace.conversations,
        messagesByConversation: workspace.messagesByConversation,
      },
      { status: seeded ? 201 : 200 },
    );
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
