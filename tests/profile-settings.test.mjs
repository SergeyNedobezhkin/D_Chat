import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);

test("profile keeps job title optional and exposes an intentional add flow", async () => {
  const dialog = await readFile(
    new URL("app/ProfileSettingsDialog.tsx", root),
    "utf8",
  );

  assert.match(dialog, /Boolean\(profile\?\.jobTitle\)/u);
  assert.match(dialog, /Добавить должность/u);
  assert.match(dialog, /Необязательно — укажите её, только если хотите/u);
  assert.match(dialog, /update\("jobTitle", null\)/u);
  assert.match(dialog, /placeholder="Например, дизайнер"/u);
  assert.doesNotMatch(dialog, /placeholder="Product Lead"/u);
  assert.doesNotMatch(dialog, /Коротко о вашей роли, экспертизе/u);
});

test("profile settings use a scoped, overflow-safe mobile layout", async () => {
  const [dialog, styles] = await Promise.all([
    readFile(new URL("app/ProfileSettingsDialog.tsx", root), "utf8"),
    readFile(new URL("app/ProfileSettingsDialog.module.css", root), "utf8"),
  ]);

  assert.match(dialog, /ProfileSettingsDialog\.module\.css/u);
  assert.match(dialog, /settings-layer \$\{styles\.root\}/u);
  assert.match(styles, /\.root\s+:global\(\.settings-scroll\)[^{]*\{[^}]*overflow-x:\s*hidden/su);
  assert.match(dialog, /<label className=\{styles.mobileSection\}>/u);
  assert.match(styles, /\.mobileSection select[\s\S]*?min-height: 44px/u);
  assert.match(styles, /max-width:\s*100vw/u);
  assert.match(styles, /@media \(max-width: 767px\)/u);
  assert.match(
    styles,
    /\.root :global\(\.settings-scroll > \*\)\s*\{[\s\S]*?flex:\s*0 0 auto;/u,
  );
  assert.match(
    styles,
    /@media \(max-width: 767px\)[\s\S]*settings-nav nav[\s\S]*display:\s*none/u,
  );
  assert.doesNotMatch(styles, /overflow-x:\s*auto/u);
});

test("profile dialog traps focus, restores it and labels compact navigation", async () => {
  const dialog = await readFile(
    new URL("app/ProfileSettingsDialog.tsx", root),
    "utf8",
  );

  assert.match(dialog, /dialogFocusableSelector/u);
  assert.match(dialog, /event\.key !== "Tab"/u);
  assert.match(dialog, /dialog\.querySelectorAll<HTMLElement>/u);
  assert.match(dialog, /last\.focus\(\)/u);
  assert.match(dialog, /first\.focus\(\)/u);
  assert.match(dialog, /previous\?\.isConnected/u);
  assert.match(dialog, /aria-label=\{`Раздел настроек: \$\{item\.label\}`\}/u);
  assert.match(dialog, /aria-current=\{tab === item\.id \? "page" : undefined\}/u);
});

test("profile muted text keeps AA contrast on light surfaces", async () => {
  const styles = await readFile(
    new URL("app/ProfileSettingsDialog.module.css", root),
    "utf8",
  );

  assert.match(styles, /--profile-muted:\s*var\(--ui-muted\)/u);
  assert.match(styles, /input::placeholder[\s\S]*color:\s*var\(--ui-muted\)/u);
  assert.doesNotMatch(styles, /#71758e|#8b8da0|#8d90a3|#8f92a4|#9598a8/u);
});
