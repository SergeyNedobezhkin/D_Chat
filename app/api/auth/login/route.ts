import { authenticateLocalAccount, toPublicAuthViewer } from "@/lib/server/local-auth";
import {
  apiErrorResponse,
  apiJson,
  readJsonObject,
  requireSameOriginMutation,
  requestIdFor,
} from "@/lib/server/http";
import { ensureD1Schema } from "@/lib/server/schema-init";
import { createAppSession, setSessionCookie } from "@/lib/server/session";
import { issueEmailVerification } from "@/lib/server/email-verification";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    requireSameOriginMutation(request);
    await ensureD1Schema();
    const input = await readJsonObject(request);
    const viewer = await authenticateLocalAccount(request, input, requestId);
    if (viewer.status === "invited") {
      return apiJson({ requestId, verification: await issueEmailVerification(request, viewer) }, { status: 202 });
    }
    const token = await createAppSession(request, viewer.id);
    return setSessionCookie(
      apiJson({
        requestId,
        viewer: toPublicAuthViewer(viewer),
        auth: { method: "local" },
      }),
      request,
      token,
    );
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
