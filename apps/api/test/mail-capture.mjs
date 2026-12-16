import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";

const messages = [];
// S3 test double on the existing disposable capture server. Keep test objects in memory until cleanup.
const objects = new Map();
let pausePut = false;
let resumePut;
let failDelivery = false;
let recoveryFailure;

function json(response, status, body) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

async function readJson(request) {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 64_000) throw new Error("Request body is too large");
  }
  return JSON.parse(body || "{}");
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", "http://mail-capture");
    if (url.pathname === "/objects" && request.method === "GET") {
      return json(response, 200, { keys: [...objects.keys()], pending: Boolean(resumePut) });
    }
    if (url.pathname === "/objects" && request.method === "PUT") {
      const control = await readJson(request);
      pausePut = control.pause === true;
      if (!pausePut) resumePut?.();
      if (control.clear) objects.clear();
      return json(response, 200, {});
    }
    if (url.pathname.startsWith("/dchat-test/tenants/")) {
      if (!request.headers.authorization?.startsWith("AWS4-HMAC-SHA256 ")) {
        return json(response, 403, {});
      }
      if (request.method === "PUT") {
        const source = request.headers["x-amz-copy-source"];
        if (source) {
          const key = "/" + decodeURIComponent(source).replace(/^\//, "");
          const data = objects.get(key);
          if (!data) return response.writeHead(404).end();
          objects.set(url.pathname, Buffer.from(data));
          response.writeHead(200, {"content-type": "application/xml"}).end("<CopyObjectResult><ETag>copy</ETag></CopyObjectResult>");
          return;
        }
        const chunks = [];
        const hash = createHash("sha256");
        for await (const chunk of request) { hash.update(chunk); chunks.push(chunk); }
        const digest = hash.digest("hex");
        if (digest !== request.headers["x-amz-content-sha256"]) return json(response, 400, {});
        objects.set(url.pathname, Buffer.concat(chunks));
        if (pausePut) {
          await new Promise(resolve => {
            const timer = setTimeout(resolve, 8000);
            resumePut = () => { clearTimeout(timer); resolve(); };
          });
          resumePut = undefined;
        }
        response.writeHead(200).end();
        return;
      }
      if (request.method === "GET") {
        const data = objects.get(url.pathname);
        if (!data) return response.writeHead(404).end();
        const match = /^bytes=([0-9]+)-([0-9]+)$/.exec(request.headers.range ?? "");
        const part = match ? data.subarray(+match[1], +match[2] + 1) : data;
        if (match) response.setHeader("content-range", "bytes " + match[1] + "-" + match[2] + "/" + data.length);
        return response.writeHead(match ? 206 : 200, { "content-length": part.length }).end(part);
      }
      if (request.method === "DELETE") {
        objects.delete(url.pathname);
        response.writeHead(204).end();
        return;
      }
    }
    if (request.method === "GET" && url.pathname === "/health") {
      return json(response, 200, { status: "ok" });
    }
    if (request.method === "GET" && url.pathname === "/messages") {
      return json(response, 200, { messages });
    }
    if (request.method === "PUT" && url.pathname === "/control") {
      const input = await readJson(request);
      recoveryFailure = input.recoveryFailure;
      failDelivery = input.failDelivery === true;
      return json(response, 200, { failDelivery });
    }
    if (request.method === "POST" && url.pathname === "/emails") {
      if (failDelivery) {
        return json(response, 503, { error: "Test delivery failure" });
      }
      if (request.headers.authorization !== "Bearer integration-mail-key") {
        return json(response, 401, { error: "Invalid API key" });
      }
      const input = await readJson(request);
      if (request.headers["idempotency-key"]?.startsWith("dchat-recovery-")) {
        if (recoveryFailure === "malformed") return json(response, 200, {});
        if (recoveryFailure === "timeout") return setTimeout(() => json(response, 200, { id: randomUUID() }), 6000);
      }
      const message = {
        id: randomUUID(),
        idempotencyKey: request.headers["idempotency-key"],
        from: input.from,
        to: input.to,
        subject: input.subject,
        text: input.text,
      };
      messages.push(message);
      return json(response, 200, { id: message.id });
    }
    return json(response, 404, { error: "Not found" });
  } catch {
    return json(response, 400, { error: "Invalid test request" });
  }
});

server.listen(3025, "0.0.0.0");
