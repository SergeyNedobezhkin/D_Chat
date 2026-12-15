import { Buffer } from "node:buffer";

type Config = {
  DCHAT_AUTH_SECRET?: string;
  DCHAT_PUBLIC_ORIGIN?: string;
  DCHAT_NEST_API_ORIGIN?: string;
  DCHAT_SECURE_COOKIES?: string;
};

type Session = {
  accessToken: string;
  refreshToken: string;
  userId: string;
  tenantId: string;
};

const encoder = new TextEncoder();
const publicPaths = ["/auth/login", "/auth/register", "/auth/verify-email"];
const refresh = "/auth/refresh";
const logout = "/auth/logout";
const revoke = "/auth/sessions/revoke-all";
const accept = "/invitations/accept";

async function sessionCodec(secret: string, scope: string) {
  const material = await crypto.subtle.digest("SHA-256", encoder.encode("dchat:bff:v1:" + secret));
  const key = await crypto.subtle.importKey("raw", material, "AES-GCM", false, ["encrypt", "decrypt"]);
  const additionalData = encoder.encode(scope);
  return {
    async seal(session: Session) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData },
        key, encoder.encode(JSON.stringify(session)));
      return Buffer.concat([iv, new Uint8Array(data)]).toString("base64url");
    },
    async open(value?: string): Promise<Session | null> {
      if (!value || value.length > 3800) return null;
      try {
        const bytes = Uint8Array.from(Buffer.from(value, "base64url"));
        const data = await crypto.subtle.decrypt({
          name: "AES-GCM", iv: bytes.slice(0, 12), additionalData,
        }, key, bytes.slice(12));
        return JSON.parse(new TextDecoder().decode(data));
      } catch {
        return null;
      }
    },
  };
}

export async function nestBff(request: Request, env: Config): Promise<Response> {
  const headers = new Headers({ "cache-control": "private, no-store" });
  const fail = (status: number) => Response.json({ code: "BFF_" + status }, { status, headers });
  try {
    const url = new URL(request.url);
    const path = url.pathname.slice("/api/nest".length);
    const method = request.method;
    const origin = new URL(env.DCHAT_PUBLIC_ORIGIN ?? "").origin;
    const api = new URL(env.DCHAT_NEST_API_ORIGIN ?? "");
    const secret = env.DCHAT_AUTH_SECRET;
    const secure = origin.startsWith("https://");
    if (!secret || encoder.encode(secret).length < 32 || !/^https?:$/.test(api.protocol) ||
        api.origin === origin || (!secure && !(env.DCHAT_SECURE_COOKIES === "false" &&
        /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)))) return fail(503);

    if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method) ||
        !/^\/(auth|admin|chats|contacts|users|messages|notifications|profile|invitations|conversations|media|pinned-conversations)(\/[\w-]+)*$/.test(path)) return fail(404);
    const login = publicPaths.includes(path);
    const issue = login || path === refresh || path === accept;
    const end = path === logout || path === revoke;
    if ((issue || end) && method !== "POST") return fail(405);
    if (path.startsWith("/auth/") && !issue && !end && path !== "/auth/me") return fail(404);
    if ((method !== "GET" && (request.headers.get("origin") !== origin ||
        request.headers.get("x-dchat-bff") !== "1")) ||
        ["cross-site", "same-site"].includes(request.headers.get("sec-fetch-site") ?? "")) return fail(403);

    const name = secure ? "__Secure-dchat-nest" : "dchat-nest-local";
    const attrs = "; HttpOnly; SameSite=Strict; Path=/api/nest" + (secure ? "; Secure" : "");
    const clear = () => headers.set("set-cookie", name + "=; Max-Age=0" + attrs);
    const codec = await sessionCodec(secret, origin + "|" + api.origin);
    const value = request.headers.get("cookie")?.split(/;\s*/).find(c => c.startsWith(name + "="));
    const session = login ? null : await codec.open(value?.slice(name.length + 1));
    if (!session && !login && path !== accept) {
      headers.set("x-dchat-session", "absent");
      if (path === logout) {
        clear();
        return new Response(null, { status: 204, headers });
      }
      return fail(401);
    }
    const expected = request.headers.get("x-dchat-viewer");
    if (session && expected && expected !== session.tenantId + ":" + session.userId) return fail(409);

    const upstream = new Headers();
    for (const key of ["content-type", "accept", "range"]) {
      const field = request.headers.get(key);
      if (field) upstream.set(key, field);
    }
    if (session && path !== refresh) upstream.set("authorization", "Bearer " + session.accessToken);
    let body: BodyInit | null = request.body;
    if (path === refresh || path === logout) {
      upstream.set("content-type", "application/json");
      body = JSON.stringify({ refreshToken: session?.refreshToken });
    } else if (path === revoke) {
      upstream.delete("content-type");
      body = null;
    }
    const result = await fetch(api.origin + "/api/v1" + path + url.search, {
      method, headers: upstream, body, redirect: "manual",
    });
    const status = result.status;
    if (status >= 300 && status < 400) return fail(502);
    if (status >= 500) return fail(status);
    if (path === refresh && (status === 401 || status === 403)) clear();
    if (end && result.ok) clear();
    if (issue && result.ok) {
      const { user, tokens, verification } = await result.json() as {
        user?: { id: string; tenantId: string };
        tokens?: { accessToken: string; refreshToken: string; refreshTokenExpiresAt: string };
        verification?: unknown;
      };
      if (status === 202 && verification) return Response.json({ verification }, { headers, status });
      if (!user?.id || !user.tenantId || !tokens?.accessToken || !tokens.refreshToken) return fail(502);
      if (path === refresh && (user.id !== session?.userId || user.tenantId !== session.tenantId)) return fail(502);
      const ttl = Math.floor((Date.parse(tokens.refreshTokenExpiresAt) - Date.now()) / 1000);
      if (!(ttl > 0)) return fail(502);
      const sealed = await codec.seal({
        accessToken: tokens.accessToken, refreshToken: tokens.refreshToken,
        tenantId: user.tenantId, userId: user.id,
      });
      if (sealed.length > 3800) return fail(502);
      headers.set("set-cookie", name + "=" + sealed + "; Max-Age=" + ttl + attrs);
      return Response.json({ user }, { status, headers });
    }
    for (const key of ["content-type", "content-disposition", "content-range", "accept-ranges", "retry-after"]) {
      const field = result.headers.get(key);
      if (field) headers.set(key, field);
    }
    return new Response(result.body, { status, headers });
  } catch {
    return fail(502);
  }
}
