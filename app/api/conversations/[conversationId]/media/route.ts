import { requireViewer } from "@/lib/server/auth";
import {
  apiErrorResponse,
  apiJson,
  requireSameOriginMutation,
  requestIdFor,
} from "@/lib/server/http";
import {
  listConversationResources,
  uploadConversationMedia,
} from "@/lib/server/media";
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
    const resources = await listConversationResources(viewer, conversationId);
    return apiJson({ requestId, ...resources });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}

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
    const upload = await uploadConversationMedia(
      viewer,
      conversationId,
      request,
      requestId,
    );
    return apiJson({ requestId, upload }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
