import assert from "node:assert/strict";
import test from "node:test";
import * as dto from "../apps/api/dist/auth/dto/update-profile.dto.js";

const now = Date.UTC(2028, 0, 29);
const limit = now + 31 * 86400000;
const parse = body => dto.parseProfile(body, now);
const invalid = body => assert.throws(() => parse(body), e => e.getStatus?.() === 400);

test("profile partial Unicode and clearing", () => {
  assert.deepEqual(parse({ bio: "  日本\n 🐱 ", jobTitle: " ", statusText: null }),
    { bio: "日本\n 🐱", jobTitle: null, statusText: null });
  for (const [key, size] of Object.entries({displayName:80, bio:280, jobTitle:80, statusText:80, statusEmoji:16})) {
    const value = "ё".repeat(size);
    assert.deepEqual(parse({ [key]: " " + value }), { [key]: value });
    for (const bad of [value+"!", 45, false, {}, [], "\ud800", "\0"]) invalid({ [key]: bad });
  }
});

test("profile rejects unknown keys, coercion and alternative enum spellings", () => {
  for (const body of [null, [], {}, {displayName:null}, {displayName:" x "},
    {email:"hi"}, {constructor:"x"}, {presenceState:"DND"}, {profileBadge:null},
    {accentColor:" sapphire"}, {presenceState:"focus\n"}]) invalid(body);
});

test("profile expiry strict calendar and inclusive 31 days", () => {
  const expiry = statusExpiresAt => ({ statusExpiresAt });
  for (const value of [null, ""]) assert.deepEqual(parse(expiry(value)), expiry(null));
  for (const value of [now+1, limit]) {
    const iso = new Date(value).toISOString();
    assert.deepEqual(parse(expiry(iso)), expiry(iso));
  }
  for (const value of [new Date(now).toISOString(), new Date(limit+1).toISOString(), now, {}, " ",
    "2028-02-01", "2028-02-01T10:00:00", "2028-01-32T00:00:00Z", "2028-02-01T24:00:00Z",
    "2028-02-01T00:00:00Z\n", "NaN"]) invalid(expiry(value));
});

test("expired profile projection hides all status fields and secrets", () => {
  const safe = { id:"x", tenantId:"y", displayName:"A B", email:"a@b", roles:[], avatarUrl:null,
    jobTitle: null, bio: null, presenceState: "available", statusEmoji: null,
      statusText: null, statusExpiresAt: null, accentColor: "sapphire", profileBadge: "none", };
  const row = {...safe, statusExpiresAt:new Date(now), statusText:"old", statusEmoji:"🌑",
    tokenVersion:7, passwordHash:"secret"};
  assert.deepEqual(dto.profileView(row, now), safe);
  assert.equal(dto.profileView(row, now-1).statusText, "old");
});
