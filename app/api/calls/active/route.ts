import { requireViewer } from "@/lib/server/auth";
import { listActiveCalls } from "@/lib/server/calls";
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
    const calls = await listActiveCalls(viewer);
    return apiJson({ requestId, calls, cursor: null });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
