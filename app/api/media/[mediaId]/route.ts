import { requireViewer } from "@/lib/server/auth";
import {
  apiErrorResponse,
  apiJson,
  requireSameOriginMutation,
  requestIdFor,
} from "@/lib/server/http";
import {
  deleteOrphanMedia,
  downloadMedia,
} from "@/lib/server/media";
import { ensureD1Schema } from "@/lib/server/schema-init";

export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ mediaId: string }>;
};

export async function GET(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    const { mediaId } = await context.params;
    return await downloadMedia(viewer, mediaId, request);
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
    const { mediaId } = await context.params;
    const result = await deleteOrphanMedia(viewer, mediaId, requestId);
    return apiJson({ requestId, ...result });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
