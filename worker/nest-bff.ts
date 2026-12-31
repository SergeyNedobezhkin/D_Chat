import { Buffer } from "node:buffer";

type Config = {
  DCHAT_NEST_ORGANIZATION_SLUG?: string;
  DCHAT_AUTH_SECRET?: string;
  DCHAT_PUBLIC_ORIGIN?: string;
  DCHAT_REALTIME_ORIGIN?: string;
  DCHAT_NEST_API_ORIGIN?: string;
  DCHAT_SECURE_COOKIES?: string;
};

type Session = {
  accessToken: string;
  refreshToken: string;
  userId: string;
  tenantId: string;
};

export function realtimeOrigin(value?: string) {
  if (!value || !/^https:\/\/[a-z0-9.-]+(:\d+)?$|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(value)) return null;
  try {return new URL(value).origin === value ? value : null;} catch {return null;}
}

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

const oauthRoot = "/api/nest/auth/oauth/";

type Issued = {
  user?: { id: string; tenantId: string };
  tokens?: { accessToken: string; refreshToken: string; refreshTokenExpiresAt: string };
  verification?: unknown;
};

async function appCookie(codec: Awaited<ReturnType<typeof sessionCodec>>, secure: boolean, {user,tokens}: Issued) {
  if (!user?.id || !user.tenantId || !tokens?.accessToken || !tokens.refreshToken) throw new Error();
  const ttl = Math.floor((Date.parse(tokens.refreshTokenExpiresAt) - Date.now()) / 1000);
  if (!(ttl > 0)) throw new Error();
  const sealed = await codec.seal({
    accessToken: tokens.accessToken, refreshToken: tokens.refreshToken,
    tenantId: user.tenantId, userId: user.id,
  });
  if (sealed.length > 3800) throw new Error();
  const name = secure ? "__Secure-dchat-nest" : "dchat-nest-local";
  return name + "=" + sealed + "; Max-Age=" + ttl + "; HttpOnly; SameSite=Strict; Path=/api/nest" + (secure ? "; Secure" : "");
}

async function oauthResponse(result: Response) {
  const reader = result.body?.getReader();
  if (!reader) throw new Error();
  try {
    if (result.status !== 200 || !result.headers.get("content-type")?.startsWith("application/json")) throw new Error();
    let size = 0;
    const chunks: Uint8Array[] = [];
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 16384) throw new Error();
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString()) as Issued & {
      authorization?:string; binding?:string; state?:string; available?:boolean; pending?:boolean; returnTo?:string;
    };
  } finally { void reader.cancel().catch(() => undefined); }
}

async function oauthBff(request: Request, env: Config, url: URL, provider: "google" | "github") {
  const providerPath = oauthRoot + provider + "/";
  const op = url.pathname.slice(providerPath.length);
  const headers = new Headers({"cache-control":"private, no-store","referrer-policy":"no-referrer"});
  const secure = env.DCHAT_PUBLIC_ORIGIN?.startsWith("https:") ?? url.protocol === "https:";
  const name = secure ? "__Secure-dchat-" + provider : "dchat-" + provider + "-local";
  const attrs = "; HttpOnly; SameSite=Lax; Path=" + providerPath + "callback" + (secure ? "; Secure" : "");
  const redirect = (location: string) => {
    headers.set("location", location);
    return new Response(null,{status:303,headers});
  };
  if (op === "callback") headers.append("set-cookie",name+"=; Max-Age=0"+attrs);
  const fail = (status: number) => op === "callback" ? redirect("/?authError=OAUTH_FLOW_INVALID")
    : Response.json({available:false},{status,headers});
  try {
    const origin = new URL(env.DCHAT_PUBLIC_ORIGIN ?? "").origin;
    const api = new URL(env.DCHAT_NEST_API_ORIGIN ?? "");
    const secret = env.DCHAT_AUTH_SECRET;
    if (url.origin !== origin || !secret || encoder.encode(secret).length < 32 || api.origin === origin ||
        !/^https?:$/.test(api.protocol) || (!secure && !(env.DCHAT_SECURE_COOKIES === "false" &&
        /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)))) return fail(503);
    if (!["availability","start","callback"].includes(op)) return fail(404);
    if (request.method !== (op === "start" ? "POST" : "GET") || url.search.length > 4096) return fail(400);
    const data: Record<string,unknown> = {callback:origin+providerPath+"callback"};
    if (op === "start") {
      if (request.headers.get("origin") !== origin || request.headers.get("x-dchat-bff") !== "1" ||
          ["cross-site","same-site"].includes(request.headers.get("sec-fetch-site") ?? "")) return fail(403);
      data.organizationSlug = env.DCHAT_NEST_ORGANIZATION_SLUG?.trim() || undefined;
      data.returnTo = url.searchParams.get("returnTo") ?? "/";
    }
    if (op === "callback") {
      const values = request.headers.get("cookie")?.split(/;\s*/).filter(c=>c.startsWith(name+"=")) ?? [];
      const value = values[0]?.slice(name.length+1) ?? "";
      const [state,binding] = value.split(".");
      const query = url.searchParams;
      if (values.length !== 1 || !/^[\w-]{43}\.[\w-]{43}$/.test(value) ||
          query.getAll("state").length !== 1 || query.get("state") !== state) return fail(400);
      data.state = state;
      data.binding = binding;
      data.code = !query.has("error") && query.getAll("code").length === 1 ? query.get("code") : null;
    }
    const body = JSON.stringify(data);
    const key = await crypto.subtle.importKey("raw",encoder.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
    const proof = await crypto.subtle.sign("HMAC",key,encoder.encode(provider+":"+op+":"+body));
    const response = await fetch(api.origin+"/api/v1/auth/oauth/"+provider+"/"+op,{
      method:"POST",redirect:"manual",signal:AbortSignal.timeout(12000),body,
      headers:{"content-type":"application/json","x-dchat-proof":Buffer.from(proof).toString("hex")},
    });
    if (op === "callback" && response.status === 409) {
      void response.body?.cancel();
      return redirect("/?authError=OAUTH_ACCOUNT_CONFLICT");
    }
    const result = await oauthResponse(response);
    if (op === "availability") return Response.json({available:result.available === true},{headers});
    if (op === "start") {
      const target = new URL(result.authorization ?? "");
      const endpoint = provider === "github" ? "https://github.com/login/oauth/authorize" : "https://accounts.google.com/o/oauth2/v2/auth";
      if (target.origin+target.pathname !== endpoint || target.searchParams.getAll("state").length !== 1 ||
          target.username || target.password || target.hash || !result.state || !result.binding ||
          !/^[\w-]{43}$/.test(result.state) || !/^[\w-]{43}$/.test(result.binding) ||
          target.searchParams.get("state") !== result.state) return fail(502);
      headers.append("set-cookie",name+"="+result.state+"."+result.binding+"; Max-Age=600"+attrs);
      return Response.json({authorization:target.href},{headers});
    }
    if (result.pending === true) return redirect("/?access=pending&provider="+provider);
    const codec = await sessionCodec(secret,origin+"|"+api.origin);
    headers.append("set-cookie",await appCookie(codec,secure,result));
    const path = result.returnTo;
    return redirect(typeof path === "string" && path.length <= 512 &&
      /^\/(?!api(?:\/|$))[\w-]+(?:\/[\w-]+)*\/?$/i.test(path) ? path : "/");
  } catch { return fail(502); }
}

const recoveryRoot = "/auth/recovery/";

async function recoveryJson(body: ReadableStream<Uint8Array> | null) {
  const reader = body?.getReader();
  if (!reader) throw new Error();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 4096) throw new Error();
      chunks.push(value);
    }
    const data: unknown = JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks)));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
    return data as Record<string, unknown>;
  } finally { void reader.cancel().catch(() => undefined); }
}

async function recoveryBff(request: Request, env: Config, url: URL, api: URL, key: string, origin: string) {
  const headers = { "cache-control": "private, no-store", "referrer-policy": "no-referrer" };
  const fail = (status: number) => Response.json({ code: "RECOVERY_UNAVAILABLE" }, { status, headers });
  const op = url.pathname.slice(("/api/nest" + recoveryRoot).length);
  if (op !== "request" && op !== "reset") return fail(404);
  if (request.method !== "POST") return fail(405);
  if (url.origin !== origin || request.headers.get("origin") !== origin ||
      request.headers.get("x-dchat-bff") !== "1" ||
      ["cross-site", "same-site"].includes(request.headers.get("sec-fetch-site") ?? "")) return fail(403);
  if (url.search || !/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) return fail(400);
  const organizationSlug = env.DCHAT_NEST_ORGANIZATION_SLUG?.trim().toLowerCase();
  if (!organizationSlug) return fail(503);
  const input = await recoveryJson(request.body).catch(() => null);
  const fields = op === "request" ? ["email"] : ["secret", "password"];
  if (!input || Object.keys(input).length !== fields.length ||
      fields.some(field => typeof input[field] !== "string")) return fail(400);

  try {
    const body = JSON.stringify({ ...input, organizationSlug, origin });
    const hmac = await crypto.subtle.importKey("raw", encoder.encode(key), {name:"HMAC",hash:"SHA-256"}, false, ["sign"]);
    const proof = await crypto.subtle.sign("HMAC", hmac, encoder.encode("recovery:" + op + ":" + body));
    const res = await fetch(api.origin + "/api/v1" + recoveryRoot + op, {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(12000), body,
      headers: { "content-type":"application/json", "x-dchat-proof":Buffer.from(proof).toString("hex") },
    });
    if (op === "reset" && res.status === 204) return new Response(null, { status: 204, headers });
    if (op === "request" && res.status === 202 && res.headers.get("content-type")?.startsWith("application/json")) {
      const result = await recoveryJson(res.body);
      if (result.accepted === true && Object.keys(result).length === 1)
        return Response.json({ accepted: true }, { status: 202, headers });
    }
    void res.body?.cancel().catch(() => undefined);
    return fail([400, 429, 503].includes(res.status) ? res.status : 502);
  } catch { return fail(502); }
}


function validCatalogQuery(params: URLSearchParams) {
  const keys = new Set<string>();
  for (const [key, value] of params) {
    if (keys.has(key)) return false;
    keys.add(key);
    switch (key) {
      case "q": if (value.trim().length > 100 || value.includes("\0")) return false; break;
      case "scope": if (!["INTERNAL", "EXTERNAL"].includes(value)) return false; break;
      case "type": if (!["DIRECT", "GROUP", "CHANNEL", "CLIENT"].includes(value)) return false; break;
      case "limit": if (!/^(?:[1-9]\d?|100)$/.test(value)) return false; break;
      case "cursor": if (!/^[\w-]{1,512}$/.test(value)) return false; break;
      default: return false;
    }
  }
  return true;
}

export async function nestBff(request: Request, env: Config): Promise<Response> {
  const headers = new Headers({ "cache-control": "private, no-store" });
  const fail = (status: number) => Response.json({ code: "BFF_" + status }, { status, headers });
  try {
    const url = new URL(request.url);
    if (url.pathname.startsWith(oauthRoot + "google/")) return oauthBff(request, env, url, "google");
    if (url.pathname.startsWith(oauthRoot + "github/")) {
      if (url.pathname === oauthRoot + "github/start" && request.method !== "POST") return fail(404);
      return oauthBff(request, env, url, "github");
    }
    const path = url.pathname.slice("/api/nest".length);
    const method = request.method;
    const origin = new URL(env.DCHAT_PUBLIC_ORIGIN ?? "").origin;
    const api = new URL(env.DCHAT_NEST_API_ORIGIN ?? "");
    const secret = env.DCHAT_AUTH_SECRET;
    const secure = origin.startsWith("https://");
    if (!secret || encoder.encode(secret).length < 32 || !/^https?:$/.test(api.protocol) ||
        api.origin === origin || (!secure && !(env.DCHAT_SECURE_COOKIES === "false" &&
        /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)))) return fail(503);

    if (path.startsWith("/admin/chats/")) return fail(404);
    if (path === "/admin/chats") {
      if (method !== "GET") return fail(405);
      if (request.body || request.headers.has("transfer-encoding") ||
          Number(request.headers.get("content-length")) !== 0 || !validCatalogQuery(url.searchParams)) return fail(400);
    }
    if (path.startsWith(recoveryRoot)) return recoveryBff(request, env, url, api, secret, origin);
    if (path.includes("/scan-status") && (method !== "GET" || url.search ||
        !/^\/media\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/scan-status$/i.test(path))) return fail(404);
    const ticketRoute = path === "/realtime/ticket";
    if (ticketRoute && (method !== "POST" || url.search || request.headers.has("transfer-encoding") ||
      (request.body && request.headers.get("content-length") !== "0"))) return fail(400);
    if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method) ||
        !ticketRoute && !(path === "/feature-flags" && method === "GET") && !/^\/(auth|admin|chats|contacts|users|messages|notifications|profile|invitations|conversations|media|pinned-conversations)(\/[\w-]+)*$/.test(path)) return fail(404);
    const login = publicPaths.includes(path);
    const issue = login || path === refresh || path === accept;
    const end = path === logout || path === revoke;
    if ((issue || end) && method !== "POST") return fail(405);
    if (path.startsWith("/auth/") && !issue && !end && path !== "/auth/me") return fail(404);
    if ((method !== "GET" && (request.headers.get("origin") !== origin ||
        request.headers.get("x-dchat-bff") !== "1")) ||
        ["cross-site", "same-site"].includes(request.headers.get("sec-fetch-site") ?? "")) {
      // Wrangler may reset a reused connection if a rejected PATCH body is left unread.
      // Discard only small, fixed-length admin commands. Never parse or forward them.
      const size = Number(request.headers.get("content-length"));
      if (method === "PATCH" && /^\/admin\/users\/[a-f0-9-]+$/i.test(path) &&
          size > 0 && size <= 4096 && !request.headers.has("content-encoding")) {
        const deadline = AbortSignal.timeout(500);
        await Promise.race([
          request.arrayBuffer().catch(() => undefined),
          new Promise(resolve => deadline.addEventListener("abort", resolve, { once: true })),
        ]);
      }
      return fail(403);
    }

    if (path === "/notifications/subscriptions" &&
        (url.search || !["GET","POST","DELETE"].includes(method) ||
         Number(request.headers.get("content-length")) > 4096)) return fail(400);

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
    const socketOrigin = realtimeOrigin(env.DCHAT_REALTIME_ORIGIN);
    if (ticketRoute) {
      if (!socketOrigin || (secure && !socketOrigin.startsWith("https:"))) return fail(503);
      const key = await crypto.subtle.importKey("raw",encoder.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
      const proof = await crypto.subtle.sign("HMAC",key,encoder.encode("realtime-v1|"+origin+"|"+upstream.get("authorization")));
      upstream.set("x-dchat-proof",Array.from(new Uint8Array(proof),n=>n.toString(16).padStart(2,"0")).join(""));
      upstream.set("x-dchat-origin",origin);
    }
    let body: BodyInit | null = ticketRoute ? null : request.body;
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
    if (ticketRoute && session) {
      if (!result.ok) return fail(status);
      const {ticket} = await result.json() as {ticket?:string};
      if (!ticket || !/^[\w-]{43}$/.test(ticket)) return fail(502);
      return Response.json({ticket,origin:socketOrigin,userId:session.userId,tenantId:session.tenantId},{headers});
    }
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
      headers.set("set-cookie", await appCookie(codec, secure, {user, tokens}));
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
