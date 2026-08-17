import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("app sessions are opaque, HttpOnly and persisted only as a digest", async () => {
  const [session, schema, migration] = await Promise.all([
    source("lib/server/session.ts"),
    source("db/schema.ts"),
    source("drizzle/0003_messy_dark_phoenix.sql"),
  ]);

  assert.match(session, /randomToken\(32\)/);
  assert.match(session, /sha256Hex\(token\)/);
  assert.match(session, /HttpOnly; SameSite=Lax/);
  assert.match(session, /Max-Age=/);
  assert.match(session, /revokeAppSession/);
  assert.match(session, /MAX_ACTIVE_SESSIONS = 10/);
  assert.match(
    session,
    /DCHAT_TRUST_PROXY_HEADERS !== "enabled"[\s\S]+return "direct-client"/,
  );
  assert.match(schema, /sessionHash: text\("session_hash"\)\.primaryKey\(\)/);
  assert.doesNotMatch(schema, /sessionToken|session_token/);
  assert.match(migration, /CREATE TABLE `auth_sessions`/);
  assert.doesNotMatch(migration, /session_token/);
});

test("local auth uses hardened PBKDF2, validation, rate limits and idempotency", async () => {
  const [cryptoSource, localAuth, registerRoute, loginRoute] =
    await Promise.all([
      source("lib/server/auth-crypto.ts"),
      source("lib/server/local-auth.ts"),
      source("app/api/auth/register/route.ts"),
      source("app/api/auth/login/route.ts"),
    ]);

  assert.match(cryptoSource, /PASSWORD_ITERATIONS = 600_000/);
  assert.match(cryptoSource, /PBKDF2/);
  assert.match(cryptoSource, /timingSafeEqual/);
  assert.match(cryptoSource, /AUTH_SECRET_MIN_BYTES = 32/);
  assert.match(localAuth, /min: 12/);
  assert.match(localAuth, /DUMMY_PASSWORD_HASH/);
  assert.match(localAuth, /login-account/);
  assert.match(localAuth, /register-account/);
  assert.match(localAuth, /authRequests/);
  assert.match(localAuth, /IDEMPOTENCY_KEY_REUSED/);
  for (const route of [registerRoute, loginRoute]) {
    assert.match(route, /requireSameOriginMutation\(request\)/);
    assert.match(route, /ensureD1Schema\(\)/);
    assert.match(route, /createAppSession/);
    assert.match(route, /setSessionCookie/);
  }
});

test("Sites identity remains first priority before the app-owned session", async () => {
  const auth = await source("lib/server/auth.ts");
  const sitesPosition = auth.indexOf("getTrustedSitesIdentity(request)");
  const sessionPosition = auth.indexOf("findAppSessionViewer(request)");

  assert.ok(sitesPosition > 0);
  assert.ok(sessionPosition > sitesPosition);
  assert.match(
    auth,
    /DCHAT_TRUST_SITES_IDENTITY[\s\S]+configured !== "enabled"/,
  );
  assert.match(auth, /method: "sites"/);
  assert.match(auth, /method: "session"/);
  assert.match(auth, /loadActiveViewerByEmail\(sitesIdentity\.email, true\)/);
  assert.match(auth, /auth\.sites\.access_activated/);
  assert.match(auth, /eq\(authAccounts\.provider, "local"\)/);
});

test("OAuth is stateful, PKCE-protected, origin-pinned and token-ephemeral", async () => {
  const [oauth, migration, startRoute, callbackRoute] = await Promise.all([
    source("lib/server/oauth.ts"),
    source("drizzle/0003_messy_dark_phoenix.sql"),
    source("app/api/auth/oauth/[provider]/start/route.ts"),
    source("app/api/auth/oauth/[provider]/callback/route.ts"),
  ]);

  assert.match(oauth, /code_challenge_method: "S256"/);
  assert.match(oauth, /code_verifier: verifier/);
  assert.match(oauth, /encryptOAuthVerifier/);
  assert.match(oauth, /decryptOAuthVerifier/);
  assert.match(oauth, /HttpOnly; SameSite=Lax/);
  assert.match(oauth, /requireOAuthStateCookie/);
  assert.match(oauth, /timingSafeTextEqual/);
  assert.match(oauth, /OAUTH_FLOW_REPLAYED/);
  assert.match(oauth, /DCHAT_PUBLIC_ORIGIN/);
  assert.match(oauth, /OAUTH_CALLBACK_ORIGIN_MISMATCH/);
  assert.match(oauth, /value\.startsWith\("\/\/"\)/);
  assert.match(oauth, /email_verified !== true/);
  assert.match(migration, /CREATE TABLE `oauth_flows`/);
  assert.doesNotMatch(migration, /access_token|refresh_token/);
  assert.match(startRoute, /requireSameOriginMutation\(request\)/);
  assert.match(startRoute, /setOAuthStateCookie/);
  assert.match(callbackRoute, /status: 303/);
  assert.match(callbackRoute, /requireOAuthStateCookie/);
  assert.match(callbackRoute, /clearOAuthStateCookie/);
  assert.match(callbackRoute, /createAppSession/);
  assert.doesNotMatch(callbackRoute, /access_token|refresh_token/);
});

test("logout revokes server state and clears the browser cookie", async () => {
  const logoutRoute = await source("app/api/auth/logout/route.ts");
  assert.match(logoutRoute, /requireSameOriginMutation\(request\)/);
  assert.match(logoutRoute, /revokeAppSession\(request\)/);
  assert.match(logoutRoute, /clearSessionCookie/);
});

test("local signup fails closed while verified OAuth keeps the configured admission policy", async () => {
  const [registration, localAuth, registerRoute, oauth, callbackRoute, admin] =
    await Promise.all([
      source("lib/server/registration.ts"),
      source("lib/server/local-auth.ts"),
      source("app/api/auth/register/route.ts"),
      source("lib/server/oauth.ts"),
      source("app/api/auth/oauth/[provider]/callback/route.ts"),
      source("lib/server/admin.ts"),
    ]);

  assert.match(registration, /DCHAT_REGISTRATION_TENANT_ID/);
  assert.match(registration, /DCHAT_REGISTRATION_APPROVAL/);
  assert.match(registration, /"automatic"/);
  assert.match(registration, /policy === "required"/);
  assert.match(registration, /owner\.role IN \('owner','admin'\)/);
  assert.match(registration, /owner\.account_type = 'internal'/);
  assert.match(registration, /owner\.status = 'active'/);
  assert.match(registration, /DCHAT_BOOTSTRAP_OWNER_EMAIL/);
  assert.match(registration, /DCHAT_BOOTSTRAP_OWNER_PASSWORD/);
  assert.match(registration, /SELECT COUNT\(\*\) AS value FROM tenants/);
  assert.match(registration, /timingSafeTextEqual/);
  assert.match(localAuth, /resolveRegistrationTenant\(\)/);
  assert.match(localAuth, /resolveOwnerBootstrap\(email, password\)/);
  assert.match(localAuth, /\("member" as const\)/);
  assert.match(localAuth, /accountType:\s*"internal" as const/);
  assert.match(localAuth, /\("invited" as const\)/);
  assert.match(localAuth, /const approvalRequired = !ownerBootstrap/);
  assert.match(localAuth, /const activateImmediately = Boolean\(ownerBootstrap\)/);
  assert.doesNotMatch(localAuth, /isRegistrationApprovalRequired/);
  assert.doesNotMatch(localAuth, /auth\.local\.registered/);
  assert.match(localAuth, /auth\.local\.access_requested/);
  assert.doesNotMatch(localAuth, /auth\.local\.access_activated/);
  assert.match(localAuth, /ACCOUNT_PENDING_APPROVAL/);
  assert.match(localAuth, /auth\.local\.owner_bootstrap/);
  assert.match(localAuth, /DCHAT_BOOTSTRAP_OWNER_RECOVERY !== "enabled"/);
  assert.match(localAuth, /auth\.local\.owner_recovery/);
  assert.match(localAuth, /account\.viewer\.role !== "owner"/);
  assert.match(localAuth, /account\.viewer\.status !== "active"/);
  assert.match(localAuth, /account\.viewer\.accountType !== "internal"/);
  assert.match(localAuth, /db\.insert\(tenants\)/);

  const pendingPosition = registerRoute.indexOf(
    'result.viewer.status !== "active"',
  );
  const sessionPosition = registerRoute.indexOf(
    "const token = await createAppSession",
  );
  assert.ok(pendingPosition > 0 && sessionPosition > pendingPosition);
  assert.match(registerRoute, /status:\s*"pending"/);
  assert.match(registerRoute, /status:\s*result\.deduplicated \? 200 : 202/);

  assert.match(oauth, /resolveRegistrationTenant\(\)/);
  assert.match(oauth, /const approvalRequired = isRegistrationApprovalRequired\(\)/);
  assert.match(oauth, /\("active" as const\)/);
  assert.match(oauth, /\("invited" as const\)/);
  assert.match(oauth, /role:\s*"member" as const/);
  assert.match(oauth, /accountType:\s*"internal" as const/);
  assert.match(oauth, /auth\.oauth\.\$\{provider\}\.access_requested/);
  assert.match(oauth, /auth\.oauth\.\$\{provider\}\.registered/);
  assert.match(oauth, /auth\.oauth\.\$\{provider\}\.access_activated/);
  assert.match(oauth, /retireUnverifiedLocalCredential/);
  assert.match(oauth, /eq\(authAccounts\.provider, "local"\)/);
  assert.match(
    oauth,
    /db\.batch\(\[[\s\S]*?db\.insert\(authAccounts\)[\s\S]*?db[\s\S]*?\.delete\(authAccounts\)/,
  );
  assert.match(oauth, /ACCOUNT_PENDING_APPROVAL/);
  assert.match(callbackRoute, /result\.viewer\.status !== "active"/);
  assert.match(
    callbackRoute,
    /pendingLocation\.searchParams\.set\("access", "pending"\)/,
  );

  assert.match(admin, /const USER_STATUSES = \["active", "disabled"\]/);
  assert.match(admin, /admin\.user\.update/);
  assert.match(admin, /authSessions/);
});

test("registration UI does not promise immediate access for unverified local signup", async () => {
  const experience = await source("app/DChatExperience.tsx");

  assert.match(
    experience,
    /Создайте профиль и присоединитесь к своему рабочему пространству\./u,
  );
  assert.equal(
    (experience.match(/Войти или зарегистрироваться/gu) ?? []).length,
    2,
  );
  assert.doesNotMatch(experience, /сразу переходите к общению/u);
});
