import { requireViewer } from "@/lib/server/auth";
import {
  apiErrorResponse,
  apiJson,
  readJsonObject,
  requireSameOriginMutation,
  requestIdFor,
} from "@/lib/server/http";
import {
  getPushPublicConfiguration,
  listViewerPushSubscriptions,
  registerPushSubscription,
  unregisterPushSubscription,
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
      webPush: getPushPublicConfiguration(),
      subscriptions: await listViewerPushSubscriptions(viewer),
    });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}

export async function POST(request: Request): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    requireSameOriginMutation(request);
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    const input = await readJsonObject(request);
    return apiJson(
      {
        requestId,
        subscription: await registerPushSubscription(viewer, input, requestId),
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
    const input = await readJsonObject(request);
    return apiJson({
      requestId,
      removed: await unregisterPushSubscription(viewer, input, requestId),
    });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
