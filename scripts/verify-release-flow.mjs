import { randomUUID } from "node:crypto";

const origin = process.env.DCHAT_VERIFY_ORIGIN ?? "http://localhost:3000";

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
    return payload;
  }
}

const owner = new Client();
const colleague = new Client();
const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
const ownerEmail = `release-owner-${suffix}@dchat.test`;
const colleagueEmail = `release-member-${suffix}@dchat.test`;
const password = `DChat-QA-${randomUUID()}!`;

const ownerAuth = await owner.request("/api/auth/register", {
  method: "POST",
  body: JSON.stringify({
    email: ownerEmail,
    displayName: "Release Owner",
    password,
    clientNonce: randomUUID(),
  }),
});
const invitation = await owner.request("/api/invitations", {
  method: "POST",
  body: JSON.stringify({
    email: colleagueEmail,
    displayName: "Release Member",
    accountType: "internal",
    memberRole: "member",
    expiresInHours: 1,
    clientNonce: randomUUID(),
  }),
});
const token = new URLSearchParams(
  new URL(invitation.invitation.inviteUrl).hash.slice(1),
).get("token");
if (!token) throw new Error("Invitation response did not contain a token.");

const colleagueAuth = await colleague.request("/api/invitations/accept", {
  method: "POST",
  body: JSON.stringify({
    token,
    mode: "local",
    displayName: "Release Member",
    password,
    clientNonce: randomUUID(),
  }),
});
const conversation = await owner.request("/api/conversations", {
  method: "POST",
  body: JSON.stringify({
    title: "Release call verification",
    kind: "direct",
    memberIds: [colleagueAuth.viewer.id],
    securityLevel: "standard",
    clientNonce: randomUUID(),
  }),
});
const started = await owner.request(
  `/api/conversations/${encodeURIComponent(conversation.conversation.id)}/calls`,
  {
    method: "POST",
    body: JSON.stringify({ mode: "video", clientNonce: randomUUID() }),
  },
);
const joined = await colleague.request(
  `/api/calls/${encodeURIComponent(started.call.id)}/join`,
  { method: "POST", body: "{}" },
);
const offer = await owner.request(
  `/api/calls/${encodeURIComponent(started.call.id)}/signals`,
  {
    method: "POST",
    body: JSON.stringify({
      type: "offer",
      toUserId: colleagueAuth.viewer.id,
      payload: { sdp: "v=0\r\n" },
    }),
  },
);
const answer = await colleague.request(
  `/api/calls/${encodeURIComponent(started.call.id)}/signals`,
  {
    method: "POST",
    body: JSON.stringify({
      type: "answer",
      toUserId: ownerAuth.viewer.id,
      payload: { sdp: "v=0\r\n" },
    }),
  },
);
const events = await colleague.request(
  `/api/calls/${encodeURIComponent(started.call.id)}/events?limit=50`,
);
const ended = await owner.request(
  `/api/calls/${encodeURIComponent(started.call.id)}/end`,
  { method: "POST", body: "{}" },
);
const iceServers = started.iceConfig?.iceServers ?? [];
const urls = iceServers.flatMap((server) =>
  Array.isArray(server.urls) ? server.urls : [server.urls],
);

process.stdout.write(
  `${JSON.stringify({
    registered: Boolean(ownerAuth.viewer?.id && colleagueAuth.viewer?.id),
    invitation: invitation.invitation.status,
    conversation: conversation.conversation.kind,
    joined: joined.call.status,
    offer: offer.event.type,
    answer: answer.event.type,
    eventCount: events.events.length,
    ended: ended.call.status,
    iceServerCount: iceServers.length,
    relayConfigured: urls.some((url) => /^turns?:/u.test(url ?? "")),
  })}\n`,
);
