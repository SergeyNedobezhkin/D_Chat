import { requireViewer } from "@/lib/server/auth";
import {
  apiErrorResponse,
  apiJson,
  readJsonObject,
  requireSameOriginMutation,
  requestIdFor,
} from "@/lib/server/http";
import {
  loadNotificationPreferences,
  updateNotificationPreferences,
} from "@/lib/server/notifications";
import { ensureD1Schema } from "@/lib/server/schema-init";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    return apiJson({
      requestId,
      preferences: await loadNotificationPreferences(viewer),
    });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}

export async function PATCH(request: Request): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    requireSameOriginMutation(request);
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    const input = await readJsonObject(request);
    return apiJson({
      requestId,
      preferences: await updateNotificationPreferences(viewer, input, requestId),
    });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
