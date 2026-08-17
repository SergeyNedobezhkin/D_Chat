import { writeFile } from "node:fs/promises";
import http from "node:http";
import { fileURLToPath } from "node:url";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);
const HOP_BY_HOP_HEADERS = new Set([
  "connection",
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
  const upstream = new URL(rawUrl);
  const isLoopback = LOOPBACK_HOSTS.has(upstream.hostname);
  if (upstream.protocol !== "https:" && !isLoopback) {
    throw new Error("The S3 proxy upstream must use HTTPS.");
  }
  upstream.pathname = upstream.pathname.replace(/\/$/u, "");
  return upstream;
}

function targetFor(upstream, incomingUrl, bucket) {
  const incoming = new URL(incomingUrl || "/", "http://127.0.0.1");
  const bucketPrefix = `/${encodeURIComponent(bucket)}`;
  if (
    incoming.pathname !== bucketPrefix &&
    !incoming.pathname.startsWith(`${bucketPrefix}/`)
  ) {
    throw new Error("The S3 proxy request is outside the configured bucket.");
  }
  const target = new URL(upstream);
  target.pathname =
    `${upstream.pathname.replace(/\/+$/u, "")}${incoming.pathname}` || "/";
  target.search = incoming.search;
  return target;
}

async function requestBody(request) {
  if (["GET", "HEAD"].includes(request.method || "GET")) return undefined;
  const chunks = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

export function createS3Proxy({ upstreamUrl, bucket, fetchImpl = fetch }) {
  const upstream = normalizeUpstream(upstreamUrl);

  return http.createServer(async (request, response) => {
    try {
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) {
        if (!value || HOP_BY_HOP_HEADERS.has(name.toLowerCase())) continue;
        headers.set(name, Array.isArray(value) ? value.join(", ") : value);
      }
      headers.set("accept-encoding", "identity");
      const method = request.method || "GET";
      const body = await requestBody(request);
      const upstreamResponse = await fetchImpl(
        targetFor(upstream, request.url, bucket),
        { method, headers, body, redirect: "manual" },
      );
      const responseBody = Buffer.from(await upstreamResponse.arrayBuffer());
      const responseHeaders = {};
      for (const [name, value] of upstreamResponse.headers) {
        if (!HOP_BY_HOP_HEADERS.has(name.toLowerCase())) {
          responseHeaders[name] = value;
        }
      }
      responseHeaders["content-length"] = String(responseBody.length);
      response.writeHead(upstreamResponse.status, responseHeaders);
      response.end(responseBody);
    } catch (error) {
      console.error(
        `S3 proxy request failed: ${error instanceof Error ? error.message : "unknown error"}`,
      );
      response.writeHead(502, { "content-type": "application/json" });
      response.end('{"error":"s3_upstream_unavailable"}');
    }
  });
}

async function runFromEnvironment() {
  const upstreamUrl = process.env.DCHAT_S3_ENDPOINT?.trim() ?? "";
  const bucket = process.env.DCHAT_S3_BUCKET?.trim() ?? "";
  if (!upstreamUrl || !bucket) {
    throw new Error("DCHAT_S3_ENDPOINT and DCHAT_S3_BUCKET are required.");
  }
  const port = Number(process.env.DCHAT_S3_PROXY_PORT || "3335");
  const server = createS3Proxy({ upstreamUrl, bucket });
  server.listen(port, "127.0.0.1", async () => {
    await writeFile("/tmp/dchat-s3-proxy.ready", "ready\n", { mode: 0o600 });
    console.log(`S3 transport proxy ready on 127.0.0.1:${port}.`);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await runFromEnvironment();
}
