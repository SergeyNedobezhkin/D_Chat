import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import postcss from "postcss";

const root = new URL("../", import.meta.url);
function load(path, globals = {}) {
  const source = readFileSync(new URL(path, root), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  runInNewContext(compiled, { exports, ...globals });
  return exports;
}
const { messageScrollTarget, isFollowingMessages } = load("app/message-scroll-state.ts");
const snapshot = (overrides = {}) => ({ conversationId: "chat-a", filter: "", firstId: "31", lastId: "60", count: 30, top: 1000, height: 3600, viewport: 600, following: false, ...overrides });

test("opening a conversation starts at the latest message", () => {
  assert.equal(messageScrollTarget(null, snapshot(), false), 3000);
  assert.equal(messageScrollTarget(snapshot(), snapshot({ conversationId: "chat-b", height: 300 }), false), 0);
});
test("incoming messages preserve the reading position away from the bottom", () => {
  assert.equal(messageScrollTarget(snapshot(), snapshot({ count: 31, lastId: "61", height: 3720 }), false), null);
});
test("new messages follow when already at bottom or sent by the reader", () => {
  const next = snapshot({ count: 31, lastId: "61", height: 3720 });
  assert.equal(messageScrollTarget(snapshot({ following: true }), next, false), 3120);
  assert.equal(messageScrollTarget(snapshot(), next, true), 3120);
  assert.ok(isFollowingMessages(2925, 3600, 600));
  assert.ok(!isFollowingMessages(2910, 3600, 600));
});
test("prepending older history preserves the same visible message", () => {
  assert.equal(messageScrollTarget(snapshot({ top: 0 }), snapshot({ count: 60, firstId: "1", height: 7200 }), false), 3600);
  assert.equal(messageScrollTarget(snapshot({ top: 20, following: true }), snapshot({ count: 60, firstId: "1", height: 7200 }), true), 3620);
});
test("search starts at its first result and never follows updates", () => {
  assert.equal(messageScrollTarget(snapshot(), snapshot({ filter: "hello", count: 5 }), false), 0);
  assert.equal(messageScrollTarget(snapshot({ filter: "hello", following: true }), snapshot({ filter: "hello", count: 6 }), true), null);
});
test("editing a message does not pull a history reader to the bottom", () => {
  assert.equal(messageScrollTarget(snapshot(), snapshot({ height: 3900 }), true), null);
});
test("overlapping modal scroll locks release correctly in either order", () => {
  for (const reverse of [false, true]) {
    const document = { body: { style: { overflow: "auto" } } };
    const { lockBodyScroll } = load("app/body-scroll-lock.ts", { document });
    const releases = [lockBodyScroll(), lockBodyScroll()];
    if (reverse) releases.reverse();
    releases[0]();
    releases[0]();
    assert.equal(document.body.style.overflow, "hidden");
    releases[1]();
    assert.equal(document.body.style.overflow, "auto");
  }
});
test("document scrolling is not globally disabled", () => {
  const css = postcss.parse(readFileSync(new URL("app/globals.css", root), "utf8"));
  const body = css.nodes.flatMap(node => node.nodes ?? []).find(node => node.type === "rule" && node.selector === "body");
  assert.ok(body);
  assert.ok(body.nodes.some(node => node.prop === "overflow-y" && node.value === "auto"));
  assert.ok(!body.nodes.some(node => node.prop === "overflow" && node.value === "hidden"));
  css.walkRules(rule => {
    if (rule.selectors.includes("body")) {
      assert.ok(!rule.nodes.some(node => ["overflow", "overflow-y"].includes(node.prop) && node.value === "hidden"), "Mobile rules must not relock document scrolling");
    }
  });
});
test("short windows scroll the sidebar and narrow forms have shrinkable grid tracks", () => {
  const shell = readFileSync(new URL("app/messenger-refresh.css", root), "utf8");
  const form = readFileSync(new URL("app/NewChatDialog.module.css", root), "utf8");
  assert.match(shell, /@media \(max-height:560px\)[\s\S]*\.sidebar \{ overflow-y:auto/);
  assert.match(shell, /\.sidebar \.conversation-list \{ flex:0 0 auto; overflow:visible/);
  assert.match(form, /new-chat-title-field\)\s*\{[^}]*grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(form, /new-chat-dialog form\)\s*\{[^}]*min-height: 0;[^}]*overflow-y: auto/s);
});
test("hover decoration is pointer-only and does not move or elevate controls", () => {
  const files = readdirSync(new URL("app/", root), { recursive: true }).filter(path => path.endsWith(".css"));
  let checked = 0;
  for (const path of files) {
    const css = postcss.parse(readFileSync(new URL(`app/${path.replaceAll('\\', '/')}`, root), "utf8"));
    css.walkRules(rule => {
      if (!rule.selector.includes(":hover")) return;
      let parent = rule.parent;
      while (parent && !(parent.type === "atrule" && parent.name === "media" && parent.params.includes("hover: hover"))) parent = parent.parent;
      assert.ok(parent, `Ungated hover: ${path} ${rule.selector}`);
      rule.walkDecls(decl => {
        if (["transform", "box-shadow"].includes(decl.prop)) assert.equal(decl.value, "none", `${path} ${rule.selector}`);
      });
      checked += 1;
    });
  }
  assert.ok(checked > 50);
});
