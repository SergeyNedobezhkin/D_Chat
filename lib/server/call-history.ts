import { getD1Binding } from "@/db";
import type { User } from "@/db/schema";
import type {
  CallHistoryDirection,
  CallHistoryDirectionFilter,
  CallHistoryItem,
  CallHistoryOutcome,
  CallHistoryOutcomeFilter,
  CallHistoryPage,
} from "@/lib/call-history-contract";
import { cleanupExpiredCallState } from "./call-maintenance";
import { ApiError } from "./http";

const DEFAULT_HISTORY_LIMIT = 30;
const MAX_HISTORY_LIMIT = 50;
const DIRECTION_FILTERS = ["all", "incoming", "outgoing"] as const;
const OUTCOME_FILTERS = [
  "all",
  "ongoing",
  "completed",
  "missed",
  "unanswered",
] as const;

type CallHistoryOptions = {
  cursor?: string | null;
  limit?: number;
  direction?: string | null;
  outcome?: string | null;
};

type HistoryRow = {
  callId: string;
  conversationId: string;
  conversationTitle: string;
  conversationKind: CallHistoryItem["conversation"]["kind"];
  peerUserId: string;
  peerDisplayName: string;
  peerAvatarUrl: string | null;
  mode: CallHistoryItem["mode"];
  status: CallHistoryItem["status"];
  direction: CallHistoryDirection;
  outcome: CallHistoryOutcome;
  createdAt: string;
  joinedAt: string | null;
  endedAt: string | null;
};

type HistoryCursor = {
  createdAt: string;
  callId: string;
};

export async function listCallHistory(
  viewer: User,
  options: CallHistoryOptions = {},
): Promise<CallHistoryPage> {
  const limit = parseLimit(options.limit);
  const direction = parseDirection(options.direction);
  const outcome = parseOutcome(options.outcome);
  const cursor = options.cursor ? decodeHistoryCursor(options.cursor) : null;
  const db = getD1Binding();

  // History is user-facing state, so a low-frequency history read performs a
  // tenant-scoped expiry pass instead of relying on the isolate-wide lazy gate.
  await cleanupExpiredCallState(db, {
    tenantId: viewer.tenantId,
    deleteExpiredEvents: false,
  });

  const predicates: string[] = [];
  const bindings: Array<string | number> = [
    viewer.id,
    viewer.id,
    viewer.tenantId,
    viewer.id,
  ];
  if (cursor) {
    predicates.push(
      "(createdAt < ? OR (createdAt = ? AND callId < ?))",
    );
    bindings.push(cursor.createdAt, cursor.createdAt, cursor.callId);
  }
  if (direction !== "all") {
    predicates.push("direction = ?");
    bindings.push(direction);
  }
  if (outcome !== "all") {
    predicates.push("outcome = ?");
    bindings.push(outcome);
  }
  bindings.push(limit + 1);

  const where = predicates.length > 0 ? `WHERE ${predicates.join(" AND ")}` : "";
  const result = await db
    .prepare(
      `WITH participant_history AS (
         SELECT
           c.id AS callId,
           c.conversation_id AS conversationId,
           conversation.title AS conversationTitle,
           conversation.kind AS conversationKind,
           peer.id AS peerUserId,
           peer.display_name AS peerDisplayName,
           peer.avatar_url AS peerAvatarUrl,
           c.mode,
           c.status,
           CASE
             WHEN c.created_by = ? THEN 'outgoing'
             ELSE 'incoming'
           END AS direction,
           CASE
             WHEN c.status IN ('ringing', 'active') THEN 'ongoing'
             WHEN c.joined_at IS NOT NULL THEN 'completed'
             WHEN c.created_by <> ? AND viewer_participant.joined_at IS NULL
               THEN 'missed'
             ELSE 'unanswered'
           END AS outcome,
           c.created_at AS createdAt,
           c.joined_at AS joinedAt,
           c.ended_at AS endedAt
         FROM call_participants AS viewer_participant
         INNER JOIN calls AS c
           ON c.tenant_id = viewer_participant.tenant_id
          AND c.id = viewer_participant.call_id
         INNER JOIN conversations AS conversation
           ON conversation.tenant_id = c.tenant_id
          AND conversation.id = c.conversation_id
         INNER JOIN call_participants AS peer_participant
           ON peer_participant.tenant_id = c.tenant_id
          AND peer_participant.call_id = c.id
          AND peer_participant.user_id <> viewer_participant.user_id
         INNER JOIN users AS peer
           ON peer.tenant_id = peer_participant.tenant_id
          AND peer.id = peer_participant.user_id
         WHERE viewer_participant.tenant_id = ?
           AND viewer_participant.user_id = ?
       )
       SELECT
         callId,
         conversationId,
         conversationTitle,
         conversationKind,
         peerUserId,
         peerDisplayName,
         peerAvatarUrl,
         mode,
         status,
         direction,
         outcome,
         createdAt,
         joinedAt,
         endedAt
       FROM participant_history
       ${where}
       ORDER BY createdAt DESC, callId DESC
       LIMIT ?`,
    )
    .bind(...bindings)
    .all<HistoryRow>();

  const hasMore = result.results.length > limit;
  const pageRows = result.results.slice(0, limit);
  const last = pageRows.at(-1);
  return {
    calls: pageRows.map(toPublicHistoryItem),
    cursor: hasMore && last ? encodeHistoryCursor(last) : null,
    hasMore,
  };
}

function toPublicHistoryItem(row: HistoryRow): CallHistoryItem {
  return {
    id: row.callId,
    conversation: {
      id: row.conversationId,
      title: row.conversationTitle,
      kind: row.conversationKind,
    },
    peer: {
      userId: row.peerUserId,
      displayName: row.peerDisplayName,
      avatarUrl: row.peerAvatarUrl,
    },
    mode: row.mode,
    status: row.status,
    direction: row.direction,
    outcome: row.outcome,
    startedAt: row.createdAt,
    joinedAt: row.joinedAt,
    endedAt: row.endedAt,
    durationMs: callDurationMs(row),
  };
}

function callDurationMs(row: HistoryRow): number | null {
  if (!row.joinedAt) return null;
  const startedAt = Date.parse(row.joinedAt);
  const finishedAt = row.endedAt ? Date.parse(row.endedAt) : Date.now();
  if (!Number.isFinite(startedAt) || !Number.isFinite(finishedAt)) return null;
  return Math.max(0, finishedAt - startedAt);
}

function parseLimit(value: number | undefined): number {
  const limit = value ?? DEFAULT_HISTORY_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_HISTORY_LIMIT) {
    throw new ApiError(
      400,
      "INVALID_LIMIT",
      `limit must be an integer between 1 and ${MAX_HISTORY_LIMIT}.`,
    );
  }
  return limit;
}

function parseDirection(value: string | null | undefined): CallHistoryDirectionFilter {
  const direction = value ?? "all";
  if (!DIRECTION_FILTERS.includes(direction as CallHistoryDirectionFilter)) {
    throw new ApiError(
      400,
      "INVALID_CALL_DIRECTION",
      "direction must be all, incoming or outgoing.",
    );
  }
  return direction as CallHistoryDirectionFilter;
}

function parseOutcome(value: string | null | undefined): CallHistoryOutcomeFilter {
  const outcome = value ?? "all";
  if (!OUTCOME_FILTERS.includes(outcome as CallHistoryOutcomeFilter)) {
    throw new ApiError(
      400,
      "INVALID_CALL_OUTCOME",
      "outcome must be all, ongoing, completed, missed or unanswered.",
    );
  }
  return outcome as CallHistoryOutcomeFilter;
}

function encodeHistoryCursor(value: {
  callId: string;
  createdAt: string;
}): string {
  return btoa(JSON.stringify([value.createdAt, value.callId]))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/u, "");
}

function decodeHistoryCursor(value: string): HistoryCursor {
  let decoded: unknown;
  try {
    if (value.length < 4 || value.length > 512 || !/^[A-Za-z0-9_-]+$/u.test(value)) {
      throw new Error("invalid cursor alphabet");
    }
    const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    decoded = JSON.parse(atob(padded));
  } catch {
    throw invalidCursor();
  }
  if (
    !Array.isArray(decoded) ||
    decoded.length !== 2 ||
    typeof decoded[0] !== "string" ||
    typeof decoded[1] !== "string" ||
    !Number.isFinite(Date.parse(decoded[0])) ||
    !/^[A-Za-z0-9:_-]{1,100}$/u.test(decoded[1])
  ) {
    throw invalidCursor();
  }
  return { createdAt: decoded[0], callId: decoded[1] };
}

function invalidCursor(): ApiError {
  return new ApiError(400, "INVALID_CURSOR", "The call history cursor is invalid.");
}
