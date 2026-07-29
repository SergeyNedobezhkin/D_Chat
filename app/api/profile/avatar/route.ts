import { requireViewer } from "@/lib/server/auth";
import {
  apiErrorResponse,
  apiJson,
  requireSameOriginMutation,
  requestIdFor,
} from "@/lib/server/http";
import {
  deleteViewerAvatar,
  uploadViewerAvatar,
} from "@/lib/server/profile";
import { ensureD1Schema } from "@/lib/server/schema-init";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    requireSameOriginMutation(request);
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    return apiJson(
      {
        requestId,
        profile: await uploadViewerAvatar(viewer, request, requestId),
      },
      { status: 201 },
    );
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}

export async function DELETE(request: Request): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    requireSameOriginMutation(request);
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    return apiJson({
      requestId,
      profile: await deleteViewerAvatar(viewer, requestId),
    });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
