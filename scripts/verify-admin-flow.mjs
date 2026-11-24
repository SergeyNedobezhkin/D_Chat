// Local-only QA: creates synthetic chat, message, report and invitation records.
// Leaves the chat archived and the invitation revoked; never prints bearer links.
import assert from "node:assert/strict";

const origin = process.env.DCHAT_VERIFY_ORIGIN ?? "http://localhost:3210";
if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(origin).hostname)) {
  throw new Error("Admin verification is restricted to an isolated localhost QA instance.");
}
const password = process.env.DCHAT_VERIFY_ADMIN_PASSWORD;
const memberPassword = process.env.DCHAT_VERIFY_MEMBER_PASSWORD;
assert.ok(password && memberPassword, "Provide QA admin/member credentials through DCHAT_VERIFY_* variables.");

async function client(email, password) {
  const login = await fetch(`${origin}/api/auth/login`, {
    method: "POST", headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(login.status, 200, "QA login");
  const { viewer } = await login.json();
  const cookie = login.headers.getSetCookie().map((value) => value.split(";", 1)[0]).join("; ");
  return { viewer, async request(path, method = "GET", body, expected = 200) {
    const response = await fetch(`${origin}${path}`, {
      method, headers: { origin, cookie, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const payload = await response.json();
    assert.equal(response.status, expected, `${method} ${path}: ${payload.error?.code ?? "unexpected status"}`);
    return payload;
  } };
}

const admin = await client(process.env.DCHAT_VERIFY_ADMIN_EMAIL, password);
const member = await client(process.env.DCHAT_VERIFY_MEMBER_EMAIL, memberPassword);
assert.equal(admin.viewer.role, "owner");
assert.equal(member.viewer.role, "member");
for (const section of ["overview", "users", "chats", "invitations", "reports", "feature-flags", "audit"]) {
  await admin.request(`/api/admin/${section}`);
  await member.request(`/api/admin/${section}`, "GET", undefined, 403);
}
const selfUpdate = await admin.request(`/api/admin/users/${admin.viewer.id}`, "PATCH", { status: "disabled" }, 409);
assert.equal(selfUpdate.error.code, "SELF_ADMIN_CHANGE_FORBIDDEN");
const users = await admin.request(`/api/admin/users?q=${encodeURIComponent(member.viewer.displayName.toUpperCase())}`);
assert.ok(users.users.some((user) => user.id === member.viewer.id), "Cyrillic user search");
const directory = await admin.request(`/api/users/search?q=${encodeURIComponent(member.viewer.displayName.toUpperCase())}`);
assert.ok(directory.users.some((user) => user.id === member.viewer.id), "Shared directory search regression");
await admin.request(`/api/contacts?q=${encodeURIComponent(member.viewer.displayName.toUpperCase())}`);
for (const query of ["Д".repeat(100), "' OR 1=1 --", "[QA]*?"]) {
  for (const route of ["/api/admin/users", "/api/admin/chats", "/api/admin/invitations", "/api/users/search", "/api/contacts"]) {
    await admin.request(`${route}?q=${encodeURIComponent(query)}`);
  }
}

const title = `Проверка админки [QA]*? ${Date.now()}`;
const { conversation } = await admin.request("/api/conversations", "POST", {
  title, kind: "group", roomType: "chat", memberIds: [member.viewer.id],
  securityLevel: "standard", clientNonce: crypto.randomUUID(),
}, 201);
const chatSearch = await admin.request(`/api/admin/chats?q=${encodeURIComponent(title.toUpperCase())}`);
assert.equal(chatSearch.chats.length, 1, "Literal metacharacters and Cyrillic chat search");
assert.equal(chatSearch.chats[0].id, conversation.id);
const { message } = await admin.request(`/api/conversations/${conversation.id}/messages`, "POST", {
  kind: "text", text: "Тестовое сообщение для проверки модерации. Не пользовательские данные.", clientNonce: crypto.randomUUID(),
}, 201);
const { report } = await member.request(`/api/messages/${message.id}/report`, "POST", {
  reason: "other", details: "Локальная проверка интерфейса администратора.", clientNonce: crypto.randomUUID(),
}, 201);
await admin.request(`/api/admin/reports/${report.id}`, "PATCH", { status: "reviewing" });
await admin.request(`/api/admin/reports/${report.id}`, "PATCH", { status: "resolved", resolution: "Проверено на локальном стенде. Нарушений нет." });
const reports = await admin.request("/api/admin/reports?status=resolved");
assert.ok(reports.reports.some((item) => item.id === report.id && item.resolution), "Moderation resolution is persisted");

for (const status of ["locked", "active", "archived"]) {
  await admin.request(`/api/admin/chats/${conversation.id}`, "PATCH", { status });
  const page = await admin.request(`/api/admin/chats?status=${status}&q=${encodeURIComponent(title)}`);
  assert.equal(page.chats[0]?.status, status);
}

const { invitation } = await admin.request("/api/admin/invitations", "POST", {
  email: `admin-qa-${Date.now()}@example.test`, displayName: "Тест приглашения [QA]*?",
  role: "member", accountType: "internal", expiresInHours: 24,
}, 201);
const invites = await admin.request(`/api/admin/invitations?q=${encodeURIComponent("ТЕСТ ПРИГЛАШЕНИЯ [qa]*?")}`);
assert.ok(invites.invitations.some((item) => item.id === invitation.id), "Cyrillic invitation search");
await admin.request(`/api/admin/invitations/${invitation.id}`, "DELETE");
const revoked = await admin.request(`/api/admin/invitations?status=revoked&q=${encodeURIComponent(invitation.email)}`);
assert.equal(revoked.invitations[0]?.status, "revoked");
const audit = await admin.request("/api/admin/audit?action=admin.chat.status&limit=1");
assert.equal(audit.entries[0]?.entityId, conversation.id);
assert.ok(audit.cursor, "Audit supports pagination");
const next = await admin.request(`/api/admin/audit?action=admin.chat.status&limit=1&cursor=${encodeURIComponent(audit.cursor)}`);
assert.notEqual(next.entries[0]?.id, audit.entries[0].id);
console.log("PASS: 7 admin sections; member RBAC; self-access guard; Unicode/literal searches; chat lock/restore/archive; report resolution; invite/revoke; audit pagination.");
