import { resolveRequestViewer } from "@/lib/server/auth";
import { apiErrorResponse, apiJson, requestIdFor } from "@/lib/server/http";
import { toPublicAuthViewer } from "@/lib/server/local-auth";
import { getAuthProviderAvailability } from "@/lib/server/oauth";
import { ensureD1Schema } from "@/lib/server/schema-init";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    await ensureD1Schema();
    const resolved = await resolveRequestViewer(request);
    return apiJson({
      requestId,
      viewer: toPublicAuthViewer(resolved.viewer),
      auth: {
        method: resolved.method === "sites" ? "sites" : "session",
      },
      providers: getAuthProviderAvailability(),
    });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
