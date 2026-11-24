import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = (path) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("admin uses shared design tokens and mobile cards instead of old theme overrides", async () => {
  const css = await source("app/admin/admin-console.module.css");
  for (const token of ["ui-canvas", "ui-surface", "ui-ink", "ui-accent", "ui-border", "ui-focus"]) {
    assert.ok(css.includes(`var(--${token})`));
  }
  assert.doesNotMatch(css, /!important|#050a12|#091321|#0d1929/);
  assert.match(css, /@media \(max-width: 1280px\)/);
  assert.match(css, /\.userHeader, \.inviteHeader \{ display: none/);
  assert.match(css, /\.userRow, \.inviteRow \{[^}]*grid-template-columns/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /min-height: 44px/);
  assert.match(css, /max-height: calc\(100dvh - 12px\)/);
});

test("admin navigation and dialogs support keyboard focus, deep links and explicit error states", async () => {
  const ui = await source("app/admin/AdminConsole.tsx");
  assert.match(ui, /window\.location\.hash\.slice\(1\)/);
  assert.match(ui, /addEventListener\("hashchange", syncSection\)/);
  assert.match(ui, /window\.history\.pushState/);
  assert.match(ui, /compactNavigation && mobileNavigationOpen \? true : undefined/);
  assert.match(ui, /getClientRects\(\)\.length > 0/);
  assert.match(ui, /aria-describedby="confirm-dialog-description"/);
  assert.match(ui, /styles\.inlineError} role="alert"/);
  assert.match(ui, /role=\{toast\.error \? "alert" : "status"\}/);
  assert.match(ui, /role="group" aria-label="Статус жалоб"/);
  assert.doesNotMatch(ui, /role="row"|role="tablist"|Control plane|Secure onboarding/);
});

test("admin disables self changes without weakening server authorization", async () => {
  const [ui, server, page] = await Promise.all([
    source("app/admin/AdminConsole.tsx"), source("lib/server/admin.ts"), source("app/admin/page.tsx"),
  ]);
  assert.match(ui, /Нельзя изменить собственную роль/);
  assert.ok((ui.match(/user\.id === props\.viewerId/g) ?? []).length >= 4);
  assert.match(server, /SELF_ADMIN_CHANGE_FORBIDDEN/);
  assert.match(server, /requireTenantRole\(viewer, \["owner", "admin"\]\)/);
  assert.match(page, /viewer\.role === "owner" \|\| viewer\.role === "admin"/);
  assert.match(ui, /const accountType = "internal" as const/);
  assert.match(ui, /option !== "guest"/);
});

test("admin directory searches use bound Unicode patterns and retain tenant filters", async () => {
  const [admin, invitations] = await Promise.all([source("lib/server/admin.ts"), source("lib/server/invitations.ts")]);
  assert.match(admin, /caseFoldSearchSql\("display_name", query\)/);
  assert.match(admin, /caseFoldSearchSql\("email", query\)/);
  assert.match(admin, /caseFoldSearchSql\("c\.title", query\)/);
  assert.match(admin, /WHERE tenant_id = \?/);
  assert.match(admin, /WHERE c\.tenant_id = \?/);
  assert.match(invitations, /caseFoldSearchSql/);
  assert.match(invitations, /eq\(invitations\.tenantId, viewer\.tenantId\)/);
});
