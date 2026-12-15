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
const { ApiError, readMultipartFormData } = await import(
  `data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`
);
const encoder = new TextEncoder();

function multipartBody(boundary, text) {
  return `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="test.txt"\r\nContent-Type: text/plain\r\n\r\n${text}\r\n--${boundary}--\r\n`;
}

function multipartRequest(body, { boundary = "dchat-test", contentLength, close = false, onCancel, onPull } = {}) {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(typeof body === "string" ? encoder.encode(body) : body);
      if (close) controller.close();
    },
    pull() {
      onPull?.();
    },
    cancel(reason) {
      onCancel?.(reason);
    },
  });
  return new Request("https://chat.example/api/upload", {
    method: "POST",
    headers: {
      "content-type": `multipart/form-data; boundary=${boundary}`,
      ...(contentLength === undefined
        ? {}
        : { "content-length": String(contentLength) }),
    },
    body: stream,
    duplex: "half",
  });
}

async function expectApiError(promise, status, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, "ApiError");
    assert.equal(error.status, status);
    assert.equal(error.code, code);
    return true;
  });
}

test("a multipart body exactly at the byte limit remains readable", async () => {
  const body = multipartBody("dchat-test", "small file");
  const request = multipartRequest(body, { close: true });
  const form = await readMultipartFormData(
    request,
    encoder.encode(body).byteLength,
    () => new ApiError(413, "UPLOAD_TOO_LARGE", "Upload exceeds the limit."),
  );

  const file = form.get("file");
  assert.equal(file.name, "test.txt");
  assert.equal(await file.text(), "small file");
});

test("an oversized declared multipart body is cancelled before reading", async () => {
  let pulls = 0;
  let cancelled = false;
  const request = multipartRequest("", {
    contentLength: 1025,
    onPull: () => {
      pulls += 1;
    },
    onCancel: () => {
      cancelled = true;
    },
  });

  await expectApiError(
    readMultipartFormData(
      request,
      1024,
      () => new ApiError(413, "UPLOAD_TOO_LARGE", "Upload exceeds the limit."),
    ),
    413,
    "UPLOAD_TOO_LARGE",
  );
  assert.equal(pulls, 0);
  assert.equal(cancelled, true);
});

test("an oversized multipart stream preserves AVATAR_TOO_LARGE and cancels the source", async () => {
  let cancelled = false;
  const request = multipartRequest(multipartBody("dchat-test", "x".repeat(2048)), {
    onCancel: () => {
      cancelled = true;
    },
  });

  await expectApiError(
    readMultipartFormData(
      request,
      512,
      () => new ApiError(413, "AVATAR_TOO_LARGE", "Avatar exceeds the limit."),
    ),
    413,
    "AVATAR_TOO_LARGE",
  );
  assert.equal(cancelled, true);
});

test("the actual multipart byte count wins over an understated Content-Length", async () => {
  const request = multipartRequest(multipartBody("dchat-test", "x".repeat(2048)), {
    contentLength: 1,
  });

  await expectApiError(
    readMultipartFormData(
      request,
      512,
      () => new ApiError(413, "UPLOAD_TOO_LARGE", "Upload exceeds the limit."),
    ),
    413,
    "UPLOAD_TOO_LARGE",
  );
});

test("media and avatar parsers apply bounded streams before multipart parsing", async () => {
  const [media, profile, http] = await Promise.all([
    readFile(new URL("lib/server/media.ts", root), "utf8"),
    readFile(new URL("lib/server/profile.ts", root), "utf8"),
    readFile(new URL("lib/server/http.ts", root), "utf8"),
  ]);

  assert.match(media, /readMultipartFormData\([\s\S]*MIME_RULES\.attachment\.maxBytes \+ 1024 \* 1024/);
  assert.match(media, /if \(error instanceof ApiError\) throw error/);
  assert.match(profile, /readMultipartFormData\([\s\S]*AVATAR_MAX_BYTES \+ 256 \* 1024/);
  assert.match(profile, /if \(error instanceof ApiError\) throw error/);
  assert.match(http, /if \(bodyLimitError\) throw bodyLimitError/);
});

test("multipart accepts a framework request wrapper across runtime boundaries", async () => {
  const request = multipartRequest(multipartBody("dchat-test", "Привет"), { close: true });
  const wrapper = {
    method: request.method, url: request.url, headers: request.headers, body: request.body,
    toString: () => "[object Request]",
  };
  const form = await readMultipartFormData(wrapper, 1024, () => new ApiError(413, "UPLOAD_TOO_LARGE", "Limit"));
  assert.equal(await form.get("file").text(), "Привет");
});
