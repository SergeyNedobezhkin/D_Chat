import { createAppSession, setSessionCookie } from "@/lib/server/session";
import { registerLocalAccount, toPublicAuthViewer } from "@/lib/server/local-auth";
import {
  apiErrorResponse,
  apiJson,
  readJsonObject,
  requireSameOriginMutation,
  requestIdFor,
} from "@/lib/server/http";
import { ensureD1Schema } from "@/lib/server/schema-init";
import { issueEmailVerification } from "@/lib/server/email-verification";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    requireSameOriginMutation(request);
    await ensureD1Schema();
    const input = await readJsonObject(request);
    const result = await registerLocalAccount(request, input, requestId);
    if (result.viewer.status !== "active") {
      const verification = await issueEmailVerification(request, result.viewer);
      return apiJson(
        {
          requestId,
          viewer: toPublicAuthViewer(result.viewer),
          auth: { method: "local" },
          verification,
          deduplicated: result.deduplicated,
        },
        { status: 202 },
      );
    }
    const token = await createAppSession(request, result.viewer.id);
    return setSessionCookie(
      apiJson(
        {
          requestId,
          viewer: toPublicAuthViewer(result.viewer),
          auth: { method: "local" },
          deduplicated: result.deduplicated,
        },
        { status: result.deduplicated ? 200 : 201 },
      ),
      request,
      token,
    );
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
