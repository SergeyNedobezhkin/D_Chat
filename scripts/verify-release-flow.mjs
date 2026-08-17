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
    if (typeof init.body === "string") {
      headers.set("content-type", "application/json");
    }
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
const member = new Client();
const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
const memberEmail = `release-member-${suffix}@dchat.test`;
const password = `DChat-QA-${randomUUID()}!`;

const adminAuth = (
  await admin.request("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: adminEmail, password: adminPassword }),
  })
).payload;
const registered = await member.request("/api/auth/register", {
  method: "POST",
  body: JSON.stringify({
    email: memberEmail,
    displayName: "Release Member",
    password,
    clientNonce: randomUUID(),
  }),
});
if (
  registered.status !== 202 ||
  registered.payload.viewer?.status !== "invited" ||
  registered.payload.approval?.status !== "pending"
) {
  throw new Error("Unverified local registration did not remain pending.");
}
const approved = (
  await admin.request(
    `/api/admin/users/${encodeURIComponent(registered.payload.viewer.id)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ status: "active" }),
    },
  )
).payload;
if (approved.user?.status !== "active") {
  throw new Error("Administrator did not activate the pending local account.");
}
const memberAuth = (
  await member.request("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: memberEmail, password }),
  })
).payload;
const conversation = (
  await admin.request("/api/conversations", {
    method: "POST",
    body: JSON.stringify({
      title: "Release group call verification",
      kind: "group",
      roomType: "chat",
      memberIds: [memberAuth.viewer.id],
      securityLevel: "standard",
      clientNonce: randomUUID(),
    }),
  })
).payload;
const textMessage = (
  await admin.request(
    `/api/conversations/${encodeURIComponent(conversation.conversation.id)}/messages`,
    {
      method: "POST",
      body: JSON.stringify({
        kind: "text",
        text: "Release smoke: message delivery",
        clientNonce: randomUUID(),
      }),
    },
  )
).payload;
const mediaForm = new FormData();
mediaForm.append(
  "file",
  new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])], {
    type: "video/webm",
  }),
  "release-video.webm",
);
mediaForm.append("purpose", "video-message");
mediaForm.append("durationMs", "1000");
const uploaded = (
  await admin.request(
    `/api/conversations/${encodeURIComponent(conversation.conversation.id)}/media`,
    { method: "POST", body: mediaForm },
  )
).payload;
const videoMessage = (
  await admin.request(
    `/api/conversations/${encodeURIComponent(conversation.conversation.id)}/messages`,
    {
      method: "POST",
      body: JSON.stringify({
        kind: "video",
        mediaId: uploaded.upload.id,
        clientNonce: randomUUID(),
      }),
    },
  )
).payload;
const readReceipt = (
  await member.request(
    `/api/conversations/${encodeURIComponent(conversation.conversation.id)}/read`,
    {
      method: "POST",
      body: JSON.stringify({ messageId: videoMessage.message.id }),
    },
  )
).payload;
async function verifyCall(mode) {
  const started = (
    await admin.request(
      `/api/conversations/${encodeURIComponent(conversation.conversation.id)}/calls`,
      {
        method: "POST",
        body: JSON.stringify({ mode, clientNonce: randomUUID() }),
      },
    )
  ).payload;
  if (started.call?.mode !== mode) {
    throw new Error(
      `Call API returned ${started.call?.mode ?? "no"} mode for ${mode}.`,
    );
  }

  const joined = (
    await member.request(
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
          toUserId: memberAuth.viewer.id,
          payload: { sdp: "v=0\r\n" },
        }),
      },
    )
  ).payload;
  const answer = (
    await member.request(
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
    await member.request(
      `/api/calls/${encodeURIComponent(started.call.id)}/events?limit=50`,
    )
  ).payload;
  const ended = (
    await admin.request(
      `/api/calls/${encodeURIComponent(started.call.id)}/end`,
      { method: "POST", body: "{}" },
    )
  ).payload;

  return {
    mode,
    joined: joined.call.status,
    offer: offer.event.type,
    answer: answer.event.type,
    eventCount: events.events.length,
    ended: ended.call.status,
    iceServers: started.iceConfig?.iceServers ?? [],
  };
}

const videoCall = await verifyCall("video");
const audioCall = await verifyCall("audio");
const iceServers = videoCall.iceServers;
const urls = iceServers.flatMap((server) =>
  Array.isArray(server.urls) ? server.urls : [server.urls],
);
const relayConfigured = urls.some((url) => /^turns?:/u.test(url ?? ""));
const requireRelay =
  new URL(origin).protocol === "https:" &&
  process.env.DCHAT_VERIFY_REQUIRE_TURN !== "disabled";
if (requireRelay && !relayConfigured) {
  throw new Error(
    "Production call verification requires at least one TURN relay endpoint.",
  );
}

process.stdout.write(
  `${JSON.stringify({
    registration: registered.payload.viewer.status,
    approval: approved.user.status,
    conversation: conversation.conversation.roomType,
    textMessage: textMessage.message.kind,
    videoMessage: videoMessage.message.kind,
    readCount: readReceipt.readCount,
    videoCall: {
      joined: videoCall.joined,
      offer: videoCall.offer,
      answer: videoCall.answer,
      eventCount: videoCall.eventCount,
      ended: videoCall.ended,
    },
    audioCall: {
      joined: audioCall.joined,
      offer: audioCall.offer,
      answer: audioCall.answer,
      eventCount: audioCall.eventCount,
      ended: audioCall.ended,
    },
    iceServerCount: iceServers.length,
    relayConfigured,
  })}\n`,
);
