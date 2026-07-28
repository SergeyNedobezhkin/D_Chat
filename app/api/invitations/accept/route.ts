import { resolveRequestViewer, type ResolvedViewer } from "@/lib/server/auth";
import { acceptInvitation } from "@/lib/server/invitations";
import { toPublicAuthViewer } from "@/lib/server/local-auth";
import { createAppSession, setSessionCookie } from "@/lib/server/session";
import {
  ApiError,
  apiErrorResponse,
  apiJson,
  readJsonObject,
  requireSameOriginMutation,
  requestIdFor,
} from "@/lib/server/http";
import { ensureD1Schema } from "@/lib/server/schema-init";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    requireSameOriginMutation(request);
    await ensureD1Schema();
    const input = await readJsonObject(request);
    const resolved = await optionalRequestViewer(request);
    const result = await acceptInvitation(
      request,
      input,
      requestId,
      resolved?.viewer ?? null,
    );
    const response = apiJson(
      {
        requestId,
        invitation: result.invitation,
        viewer: toPublicAuthViewer(result.user),
        auth: {
          method:
            result.provisioned
              ? "local"
              : resolved?.method === "sites"
                ? "sites"
                : "session",
        },
        deduplicated: result.deduplicated,
      },
      {
        status: result.provisioned && !result.deduplicated ? 201 : 200,
        headers: { "referrer-policy": "no-referrer" },
      },
    );
    if (!result.provisioned) return response;

    const sessionToken = await createAppSession(request, result.user.id);
    return setSessionCookie(response, request, sessionToken);
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}

async function optionalRequestViewer(
  request: Request,
): Promise<ResolvedViewer | null> {
  try {
    return await resolveRequestViewer(request);
  } catch (error) {
    if (
      error instanceof ApiError &&
      (error.code === "AUTH_REQUIRED" || error.code === "NOT_PROVISIONED")
    ) {
      return null;
    }
    throw error;
  }
}
