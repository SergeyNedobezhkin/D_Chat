import { requireViewer } from "@/lib/server/auth";
import { revokeInvitation } from "@/lib/server/invitations";
import {
  apiErrorResponse,
  apiJson,
  requireSameOriginMutation,
  requestIdFor,
} from "@/lib/server/http";
import { ensureD1Schema } from "@/lib/server/schema-init";

export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ invitationId: string }>;
};

export async function DELETE(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    requireSameOriginMutation(request);
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    const { invitationId } = await context.params;
    const invitation = await revokeInvitation(
      viewer,
      invitationId,
      requestId,
    );
    return apiJson({ requestId, invitation });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
