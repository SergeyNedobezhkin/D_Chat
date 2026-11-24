import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const source = (path) => readFile(new URL(path, root), "utf8");

test("call history is participant and tenant scoped without a new persistence table", async () => {
  const [history, contract] = await Promise.all([
    source("lib/server/call-history.ts"),
    source("lib/call-history-contract.ts"),
  ]);

  assert.match(history, /FROM call_participants AS viewer_participant/);
  assert.match(history, /INNER JOIN calls AS c/);
  assert.match(history, /c\.tenant_id = viewer_participant\.tenant_id/);
  assert.match(history, /c\.id = viewer_participant\.call_id/);
  assert.match(history, /viewer_participant\.tenant_id = \?/);
  assert.match(history, /viewer_participant\.user_id = \?/);
  assert.match(history, /peer_participant\.user_id <> viewer_participant\.user_id/);
  assert.match(history, /peer\.tenant_id = peer_participant\.tenant_id/);
  assert.doesNotMatch(history, /INSERT INTO|CREATE TABLE|call_events/);
  assert.doesNotMatch(history, /payload_json|offerSdp|answerSdp|candidateJson/);

  assert.match(contract, /"incoming" \| "outgoing"/);
  assert.match(contract, /"ongoing"/);
  assert.match(contract, /"completed"/);
  assert.match(contract, /"missed"/);
  assert.match(contract, /"unanswered"/);
  assert.match(contract, /durationMs: number \| null/);
});

test("call history classifies direction and outcomes from durable lifecycle fields", async () => {
  const history = await source("lib/server/call-history.ts");

  assert.match(history, /WHEN c\.created_by = \? THEN 'outgoing'/);
  assert.match(history, /ELSE 'incoming'/);
  assert.match(
    history,
    /WHEN c\.status IN \('ringing', 'active'\) THEN 'ongoing'/,
  );
  assert.match(history, /WHEN c\.joined_at IS NOT NULL THEN 'completed'/);
  assert.match(
    history,
    /c\.created_by <> \? AND viewer_participant\.joined_at IS NULL[\s\S]*THEN 'missed'/,
  );
  assert.match(history, /ELSE 'unanswered'/);
  assert.match(history, /cleanupExpiredCallState\(db, \{/);
  assert.match(history, /tenantId: viewer\.tenantId/);
  assert.match(history, /Math\.max\(0, finishedAt - startedAt\)/);
});

test("call history cursor and filters are bounded and deterministic", async () => {
  const history = await source("lib/server/call-history.ts");

  assert.match(history, /const DEFAULT_HISTORY_LIMIT = 30/);
  assert.match(history, /const MAX_HISTORY_LIMIT = 50/);
  assert.match(history, /ORDER BY createdAt DESC, callId DESC/);
  assert.match(history, /createdAt < \? OR \(createdAt = \? AND callId < \?\)/);
  assert.match(history, /results\.slice\(0, limit\)/);
  assert.match(history, /hasMore && last \? encodeHistoryCursor\(last\) : null/);
  assert.match(history, /"INVALID_CURSOR"/);
  assert.match(history, /"INVALID_CALL_DIRECTION"/);
  assert.match(history, /"INVALID_CALL_OUTCOME"/);
  assert.match(history, /direction = \?/);
  assert.match(history, /outcome = \?/);
});

test("call history API is authenticated, non-cacheable and read-only", async () => {
  const route = await source("app/api/calls/history/route.ts");

  assert.match(route, /export async function GET/);
  assert.match(route, /await requireViewer\(request\)/);
  assert.match(route, /await ensureD1Schema\(\)/);
  assert.match(route, /listCallHistory\(viewer, \{/);
  assert.match(route, /searchParams\.get\("cursor"\)/);
  assert.match(route, /searchParams\.get\("direction"\)/);
  assert.match(route, /searchParams\.get\("outcome"\)/);
  assert.match(route, /return apiJson\(\{ requestId, \.\.\.page \}\)/);
  assert.doesNotMatch(route, /requireSameOriginMutation|export async function POST/);
});

test("standalone calls panel keeps filtering compact and every attempt explicit", async () => {
  const [component, styles, shell] = await Promise.all([
    source("app/CallHistoryPanel.tsx"),
    source("app/CallHistoryPanel.module.css"),
    source("app/DChatShell.tsx"),
  ]);

  assert.match(component, /type HistoryFilter = "all" \| "missed"/);
  assert.match(component, /Пропущенные/);
  assert.doesNotMatch(component, /label: "Входящие"/);
  assert.doesNotMatch(component, /label: "Исходящие"/);
  assert.doesNotMatch(component, /label: "Состоявшиеся"/);
  assert.match(component, /\/api\/calls\/history/);
  assert.match(component, /query\.set\("outcome", "missed"\)/);
  assert.match(component, /onOpenConversation\?\.\(call\.conversation\.id\)/);
  assert.match(component, /groupCallsByDay\(calls\)/);
  assert.match(component, /callSummary\(call\)/);
  assert.match(component, /return `\$\{direction\} \$\{mode\}`/);
  assert.match(
    component,
    /callAriaLabel[\s\S]*callSummary\(call\)[\s\S]*outcomeLabel\([\s\S]*call/,
  );
  assert.match(component, /formatCallDuration\(call\.durationMs\)/);
  assert.match(component, /aria-label=\{callAriaLabel\(call\)\}/);
  assert.match(component, /Показать ещё/);
  assert.match(styles, /@media \(max-width: 640px\)/);
  assert.match(styles, /@media \(max-width: 360px\)/);
  assert.match(styles, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(styles, /background: var\(--ui-surface\)/);
  assert.match(styles, /color: var\(--ui-muted\)/);
  assert.match(component, /onCall\(call\.conversation\.id, call\.mode\)/);
  assert.doesNotMatch(styles, /#7a8194|#8a90a1|#7f8697|#70778a/);
  assert.doesNotMatch(styles, /#15162a|#0f1020|#101324/);
  assert.match(shell, /import \{ CallHistoryPanel \}/);
  assert.match(shell, /const \[callHistoryOpen, setCallHistoryOpen\]/);
  assert.match(shell, /<CallHistoryPanel/);
  assert.match(shell, /onBack=\{\(\) => \{/);
  assert.match(component, /aria-label="Вернуться к чатам"/);
  assert.match(shell, /className=\{callHistoryOpen \? "active" : ""\}/);
  assert.match(shell, /История звонков/);
});
