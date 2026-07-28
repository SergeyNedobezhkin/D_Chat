import { updateAdminReport } from "@/lib/server/admin";
import { requireViewer } from "@/lib/server/auth";
import {
  apiErrorResponse,
  apiJson,
  readJsonObject,
  requireSameOriginMutation,
  requestIdFor,
} from "@/lib/server/http";
import { ensureD1Schema } from "@/lib/server/schema-init";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ reportId: string }> };

export async function PATCH(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    requireSameOriginMutation(request);
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    const { reportId } = await context.params;
    const input = await readJsonObject(request);
    const report = await updateAdminReport(
      viewer,
      reportId,
      input,
      requestId,
    );
    return apiJson({ requestId, report });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
