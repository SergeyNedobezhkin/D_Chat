import { requireViewer } from "@/lib/server/auth";
import { apiErrorResponse, requestIdFor } from "@/lib/server/http";
import { downloadTenantAvatar } from "@/lib/server/profile";
import { ensureD1Schema } from "@/lib/server/schema-init";

export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ userId: string }>;
};

export async function GET(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    const { userId } = await context.params;
    return await downloadTenantAvatar(viewer, userId);
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
