import { writeFile } from "node:fs/promises";
import http from "node:http";
import { fileURLToPath } from "node:url";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);
const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "content-encoding",
  "content-length",
  "host",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

function normalizeUpstream(rawUrl) {
  const normalized = rawUrl.replace(/^libsql:/i, "https:");
  const upstream = new URL(normalized);
  const isLoopback = LOOPBACK_HOSTS.has(upstream.hostname);
  if (upstream.protocol !== "https:" && !isLoopback) {
    throw new Error("The libSQL proxy upstream must use HTTPS.");
  }
  return upstream;
}

function targetFor(upstream, incomingUrl) {
  const incoming = new URL(incomingUrl || "/", "http://127.0.0.1");
  const target = new URL(upstream);
  const basePath = upstream.pathname.replace(/\/$/, "");
  target.pathname = `${basePath}${incoming.pathname}` || "/";
  target.search = incoming.search;
  target.hash = "";
  return target;
}

export function createLibSqlProxy({ upstreamUrl, authToken, fetchImpl = fetch }) {
  const upstream = normalizeUpstream(upstreamUrl);

  return http.createServer(async (request, response) => {
    try {
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) {
        if (!value || HOP_BY_HOP_HEADERS.has(name.toLowerCase())) continue;
        headers.set(name, Array.isArray(value) ? value.join(", ") : value);
      }
      headers.set("accept-encoding", "identity");
      if (authToken) headers.set("authorization", `Bearer ${authToken}`);

      const method = request.method || "GET";
      const init = {
        method,
        headers,
        redirect: "manual",
      };
      if (!new Set(["GET", "HEAD"]).has(method)) {
        init.body = request;
        init.duplex = "half";
      }

      const upstreamResponse = await fetchImpl(
        targetFor(upstream, request.url),
        init,
      );
      const body = Buffer.from(await upstreamResponse.arrayBuffer());
      const responseHeaders = {};
      for (const [name, value] of upstreamResponse.headers) {
        if (!HOP_BY_HOP_HEADERS.has(name.toLowerCase())) {
          responseHeaders[name] = value;
        }
      }
      responseHeaders["content-length"] = String(body.length);
      response.writeHead(upstreamResponse.status, responseHeaders);
      response.end(body);
    } catch (error) {
      console.error(
        `libSQL proxy request failed: ${error instanceof Error ? error.message : "unknown error"}`,
      );
      response.writeHead(502, { "content-type": "application/json" });
      response.end('{"error":"libsql_upstream_unavailable"}');
    }
  });
}

async function runFromEnvironment() {
  const upstreamUrl = process.env.DCHAT_LIBSQL_URL?.trim() ?? "";
  const authToken = process.env.DCHAT_LIBSQL_AUTH_TOKEN?.trim() ?? "";
  if (!upstreamUrl || !authToken) {
    throw new Error("DCHAT_LIBSQL_URL and DCHAT_LIBSQL_AUTH_TOKEN are required.");
  }

  const port = Number(process.env.DCHAT_LIBSQL_PROXY_PORT || "3334");
  const server = createLibSqlProxy({ upstreamUrl, authToken });
  server.listen(port, "127.0.0.1", async () => {
    await writeFile("/tmp/dchat-libsql-proxy.ready", "ready\n", {
      mode: 0o600,
    });
    console.log(`libSQL transport proxy ready on 127.0.0.1:${port}.`);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await runFromEnvironment();
}
