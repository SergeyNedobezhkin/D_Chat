import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

const messages = [];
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
