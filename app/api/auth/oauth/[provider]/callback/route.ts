import { ApiError, apiErrorResponse, requestIdFor } from "@/lib/server/http";
import {
  clearOAuthStateCookie,
  completeOAuthFlow,
  getPublicOrigin,
  parseOAuthProvider,
  requireOAuthStateCookie,
  type OAuthProvider,
} from "@/lib/server/oauth";
import { ensureD1Schema } from "@/lib/server/schema-init";
import { createAppSession, setSessionCookie } from "@/lib/server/session";

export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ provider: string }>;
};

export async function GET(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const requestId = requestIdFor(request);
  let provider: OAuthProvider | null = null;
  try {
    await ensureD1Schema();
    provider = parseOAuthProvider((await context.params).provider);
    const url = new URL(request.url);
    const state = url.searchParams.get("state") ?? "";
    requireOAuthStateCookie(request, provider, state);
    if (url.searchParams.has("error")) {
      throw new ApiError(
        401,
        "OAUTH_ACCESS_DENIED",
        "Authorization was cancelled or denied by the identity provider.",
      );
    }
    const code = url.searchParams.get("code") ?? "";
    const result = await completeOAuthFlow(
      request,
      provider,
      state,
      code,
      requestId,
    );
    if (result.viewer.status !== "active") {
      const pendingLocation = new URL("/", getPublicOrigin(request));
      pendingLocation.searchParams.set("access", "pending");
      pendingLocation.searchParams.set("provider", provider);
      return clearOAuthStateCookie(
        new Response(null, {
          status: 303,
          headers: {
            "cache-control": "no-store",
            location: pendingLocation.toString(),
            "referrer-policy": "no-referrer",
          },
        }),
        request,
        provider,
      );
    }
    const token = await createAppSession(request, result.viewer.id);
    return clearOAuthStateCookie(setSessionCookie(
      new Response(null, {
        status: 303,
        headers: {
          "cache-control": "no-store",
          location: `${getPublicOrigin(request)}${result.returnTo}`,
          "referrer-policy": "no-referrer",
        },
      }),
      request,
      token,
    ), request, provider);
  } catch (error) {
    let response: Response;
    if (error instanceof ApiError) {
      try {
        const location = new URL("/", getPublicOrigin(request));
        location.searchParams.set("authError", error.code);
        response = new Response(null, {
          status: 303,
          headers: {
            "cache-control": "no-store",
            location: location.toString(),
            "referrer-policy": "no-referrer",
          },
        });
        return provider
          ? clearOAuthStateCookie(response, request, provider)
          : response;
      } catch {
        // Fall through to a structured error when the public origin is absent.
      }
    }
    response = apiErrorResponse(error, requestId);
    return provider
      ? clearOAuthStateCookie(response, request, provider)
      : response;
  }
}
