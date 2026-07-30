import { randomUUID } from "node:crypto";

const origin = process.env.DCHAT_VERIFY_ORIGIN ?? "http://localhost:3000";
const adminEmail = process.env.DCHAT_VERIFY_ADMIN_EMAIL?.trim();
const adminPassword = process.env.DCHAT_VERIFY_ADMIN_PASSWORD;

if (!adminEmail || !adminPassword) {
  throw new Error(
    "Set DCHAT_VERIFY_ADMIN_EMAIL and DCHAT_VERIFY_ADMIN_PASSWORD to an existing active DChat administrator.",
  );
}

class Client {
  cookie = "";

  async request(path, init = {}) {
    const headers = new Headers(init.headers);
    headers.set("accept", "application/json");
    headers.set("origin", origin);
    if (init.body !== undefined) headers.set("content-type", "application/json");
    if (this.cookie) headers.set("cookie", this.cookie);
    const response = await fetch(new URL(path, origin), {
      ...init,
      headers,
      redirect: "manual",
    });
    const setCookies = response.headers.getSetCookie?.() ?? [];
    if (setCookies.length) {
      this.cookie = setCookies
        .map((value) => value.split(";", 1)[0])
        .join("; ");
    }
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(
        `${init.method ?? "GET"} ${path}: ${response.status} ${
          payload?.error?.code ?? payload?.error?.message ?? "request failed"
        }`,
      );
    }
    return { payload, status: response.status };
  }
}

const admin = new Client();
const customer = new Client();
const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
const customerEmail = `release-customer-${suffix}@dchat.test`;
const password = `DChat-QA-${randomUUID()}!`;

const adminAuth = (
  await admin.request("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: adminEmail, password: adminPassword }),
  })
).payload;
const requested = await customer.request("/api/auth/register", {
  method: "POST",
  body: JSON.stringify({
    email: customerEmail,
    displayName: "Release Customer",
    password,
    clientNonce: randomUUID(),
  }),
});
if (
  requested.status !== 202 ||
  requested.payload.viewer?.status !== "invited" ||
  requested.payload.approval?.status !== "pending"
) {
  throw new Error("Registration did not enter the pending approval state.");
}

const approved = (
  await admin.request(
    `/api/admin/users/${encodeURIComponent(requested.payload.viewer.id)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ status: "active" }),
    },
  )
).payload;
const customerAuth = (
  await customer.request("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: customerEmail, password }),
  })
).payload;
const conversation = (
  await admin.request("/api/conversations", {
    method: "POST",
    body: JSON.stringify({
      title: "Release client meeting verification",
      kind: "customer",
      roomType: "meeting",
      memberIds: [customerAuth.viewer.id],
      securityLevel: "confidential",
      clientNonce: randomUUID(),
    }),
  })
).payload;
const started = (
  await admin.request(
    `/api/conversations/${encodeURIComponent(conversation.conversation.id)}/calls`,
    {
      method: "POST",
      body: JSON.stringify({ mode: "video", clientNonce: randomUUID() }),
    },
  )
).payload;
const joined = (
  await customer.request(
    `/api/calls/${encodeURIComponent(started.call.id)}/join`,
    { method: "POST", body: "{}" },
  )
).payload;
const offer = (
  await admin.request(
    `/api/calls/${encodeURIComponent(started.call.id)}/signals`,
    {
      method: "POST",
      body: JSON.stringify({
        type: "offer",
        toUserId: customerAuth.viewer.id,
        payload: { sdp: "v=0\r\n" },
      }),
    },
  )
).payload;
const answer = (
  await customer.request(
    `/api/calls/${encodeURIComponent(started.call.id)}/signals`,
    {
      method: "POST",
      body: JSON.stringify({
        type: "answer",
        toUserId: adminAuth.viewer.id,
        payload: { sdp: "v=0\r\n" },
      }),
    },
  )
).payload;
const events = (
  await customer.request(
    `/api/calls/${encodeURIComponent(started.call.id)}/events?limit=50`,
  )
).payload;
const ended = (
  await admin.request(
    `/api/calls/${encodeURIComponent(started.call.id)}/end`,
    { method: "POST", body: "{}" },
  )
).payload;
const iceServers = started.iceConfig?.iceServers ?? [];
const urls = iceServers.flatMap((server) =>
  Array.isArray(server.urls) ? server.urls : [server.urls],
);

process.stdout.write(
  `${JSON.stringify({
    registration: requested.payload.approval.status,
    approval: approved.user.status,
    conversation: conversation.conversation.roomType,
    joined: joined.call.status,
    offer: offer.event.type,
    answer: answer.event.type,
    eventCount: events.events.length,
    ended: ended.call.status,
    iceServerCount: iceServers.length,
    relayConfigured: urls.some((url) => /^turns?:/u.test(url ?? "")),
  })}\n`,
);
