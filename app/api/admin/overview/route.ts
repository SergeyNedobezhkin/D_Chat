import { getAdminOverview } from "@/lib/server/admin";
import { requireViewer } from "@/lib/server/auth";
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
    const viewer = await requireViewer(request);
    const overview = await getAdminOverview(viewer);
    return apiJson({ requestId, overview });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
