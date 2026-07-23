import { requireViewer } from "@/lib/server/auth";
import {
  loadConversationMessages,
  sendMessage,
} from "@/lib/server/chat";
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

type RouteContext = {
  params: Promise<{ conversationId: string }>;
};

export async function GET(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    requireSameOriginMutation(request);
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    const { conversationId } = await context.params;
    const url = new URL(request.url);
    const cursor = url.searchParams.get("cursor");
    const rawLimit = url.searchParams.get("limit");
    const limit = rawLimit === null ? 30 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      throw new ApiError(
        400,
        "INVALID_LIMIT",
        "limit must be an integer between 1 and 50.",
      );
    }

    const page = await loadConversationMessages(
      viewer,
      conversationId,
      cursor,
      limit,
    );

    return apiJson({
      requestId,
      cursor: page.cursor,
      conversationId,
      messages: page.messages,
    });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}

export async function POST(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    requireSameOriginMutation(request);
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    const { conversationId } = await context.params;
    const input = await readJsonObject(request);
    const result = await sendMessage(
      viewer,
      conversationId,
      input,
      requestId,
    );

    return apiJson(
      {
        requestId,
        cursor: result.cursor,
        message: result.message,
        outboxEventId: result.outboxEventId,
        deduplicated: result.deduplicated,
      },
      { status: result.deduplicated ? 200 : 201 },
    );
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
