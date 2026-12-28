import assert from "node:assert/strict";
import { createECDH } from "node:crypto";
import { PushTransport } from "../dist/modules/notifications/push-transport.js";
import { PushWorker } from "../dist/modules/notifications/push-worker.js";

assert.equal(
  process.env.DCHAT_AUTH_SECRET,
  "integration-only-secret-for-disposable-services",
);
const key = createECDH("prime256v1");
process.env.DCHAT_VAPID_PUBLIC_KEY = key.generateKeys().toString("base64url");
process.env.DCHAT_VAPID_PRIVATE_KEY = Buffer.from(
  key.getPrivateKey("hex").padStart(64, "0"),
  "hex",
).toString("base64url");
process.env.DCHAT_VAPID_SUBJECT = "mailto:push@example.org";
// Integration controls the workers explicitly. Browser runs use the normal scheduler.
if (!process.env.DCHAT_REGISTRATION_TENANT_ID)
  PushWorker.prototype.onModuleInit = function () {};
const seen = new Set();
PushTransport.prototype.post = async function (request) {
  assert.equal(request.headers.get("content-encoding"), "aes128gcm");
  assert.equal(request.redirect, "error");
  const path = new URL(request.url).pathname;
  if (path.includes("/expire/")) return new Response(null, { status: 410 });
  if (path.includes("/retry/") && !seen.has(path)) {
    seen.add(path);
    return new Response(null, { status: 503 });
  }
  return new Response(null, { status: 201 });
};
