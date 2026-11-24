import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const source = await readFile(new URL("lib/server/http.ts", root), "utf8");
const javascript = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.ES2022,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;
const {
  JSON_BODY_LIMIT_BYTES,
  readJsonObject,
} = await import(
  `data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`
);
const encoder = new TextEncoder();

function requestWithJson(body, headers = {}) {
  return new Request("https://chat.example/api/test", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
}

function requestWithStream(chunks, { contentLength, onCancel, onPull } = {}) {
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(
          typeof chunk === "string" ? encoder.encode(chunk) : chunk,
        );
      }
    },
    pull() {
      onPull?.();
    },
    cancel(reason) {
      onCancel?.(reason);
    },
  });
  return new Request("https://chat.example/api/test", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(contentLength === undefined
        ? {}
        : { "content-length": String(contentLength) }),
    },
    body: stream,
    duplex: "half",
  });
}

function jsonAtSize(size) {
  const prefix = '{"value":"';
  const suffix = '"}';
  const padding = size - encoder.encode(prefix + suffix).byteLength;
  return prefix + "x".repeat(padding) + suffix;
}

async function expectApiError(promise, status, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, "ApiError");
    assert.equal(error.status, status);
    assert.equal(error.code, code);
    return true;
  });
}

test("JSON objects within the byte limit retain their existing behavior", async () => {
  const result = await readJsonObject(requestWithJson('{"message":"Привет"}'));
  assert.deepEqual(result, { message: "Привет" });
});

test("a JSON body exactly at the byte limit is accepted", async () => {
  const body = jsonAtSize(JSON_BODY_LIMIT_BYTES);
  assert.equal(encoder.encode(body).byteLength, JSON_BODY_LIMIT_BYTES);

  const result = await readJsonObject(requestWithJson(body));
  assert.equal(
    result.value.length,
    JSON_BODY_LIMIT_BYTES - encoder.encode('{"value":""}').byteLength,
  );
});

test("an oversized declared body is cancelled before it is read", async () => {
  let pulls = 0;
  let cancelled = false;
  const request = requestWithStream([], {
    contentLength: JSON_BODY_LIMIT_BYTES + 1,
    onPull: () => {
      pulls += 1;
    },
    onCancel: () => {
      cancelled = true;
    },
  });

  await expectApiError(
    readJsonObject(request),
    413,
    "REQUEST_BODY_TOO_LARGE",
  );
  assert.equal(pulls, 0);
  assert.equal(cancelled, true);
});

test("an oversized streamed body without Content-Length is cancelled", async () => {
  let cancelReason = null;
  const request = requestWithStream([jsonAtSize(JSON_BODY_LIMIT_BYTES + 1)], {
    onCancel: (reason) => {
      cancelReason = reason;
    },
  });

  await expectApiError(
    readJsonObject(request),
    413,
    "REQUEST_BODY_TOO_LARGE",
  );
  assert.equal(cancelReason, "Request body too large");
});

test("the actual byte count wins over an understated Content-Length", async () => {
  const request = requestWithStream([jsonAtSize(JSON_BODY_LIMIT_BYTES + 1)], {
    contentLength: 1,
  });

  await expectApiError(
    readJsonObject(request),
    413,
    "REQUEST_BODY_TOO_LARGE",
  );
});

test("the limit counts UTF-8 bytes rather than JavaScript characters", async () => {
  const body = `{"value":"${"я".repeat(JSON_BODY_LIMIT_BYTES)}"}`;
  assert.ok(body.length < encoder.encode(body).byteLength);

  await expectApiError(
    readJsonObject(requestWithJson(body)),
    413,
    "REQUEST_BODY_TOO_LARGE",
  );
});

test("malformed JSON below the limit still returns INVALID_JSON", async () => {
  await expectApiError(
    readJsonObject(requestWithJson('{"unfinished":')),
    400,
    "INVALID_JSON",
  );
});

test("non-object JSON and unsupported media types keep their contracts", async () => {
  await expectApiError(
    readJsonObject(requestWithJson("[]")),
    400,
    "INVALID_BODY",
  );
  await expectApiError(
    readJsonObject(requestWithJson("{}", { "content-type": "text/plain" })),
    415,
    "UNSUPPORTED_MEDIA_TYPE",
  );
});
