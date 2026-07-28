import {
  beginOAuthFlow,
  parseOAuthProvider,
  setOAuthStateCookie,
} from "@/lib/server/oauth";
import {
  apiErrorResponse,
  requireSameOriginMutation,
  requestIdFor,
} from "@/lib/server/http";
import { ensureD1Schema } from "@/lib/server/schema-init";

export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ provider: string }>;
};

export async function GET(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    requireSameOriginMutation(request);
    await ensureD1Schema();
    const provider = parseOAuthProvider((await context.params).provider);
    const returnTo = new URL(request.url).searchParams.get("returnTo");
    const flow = await beginOAuthFlow(request, provider, returnTo);
    return setOAuthStateCookie(
      new Response(null, {
        status: 302,
        headers: {
          "cache-control": "no-store",
          location: flow.authorizationUrl,
          "referrer-policy": "no-referrer",
        },
      }),
      request,
      provider,
      flow.state,
    );
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
