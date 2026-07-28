import {
  apiErrorResponse,
  apiJson,
  requireSameOriginMutation,
  requestIdFor,
} from "@/lib/server/http";
import { ensureD1Schema } from "@/lib/server/schema-init";
import { clearSessionCookie, revokeAppSession } from "@/lib/server/session";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    requireSameOriginMutation(request);
    await ensureD1Schema();
    await revokeAppSession(request);
    return clearSessionCookie(
      apiJson({ requestId, signedOut: true }),
      request,
    );
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
