import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  or,
} from "drizzle-orm";
import { getD1Binding, getDb } from "@/db";
import {
  auditLog,
  callEvents,
  callParticipants,
  calls,
  members,
  notificationOutbox,
  users,
  type Call,
  type CallEvent,
  type CallParticipant,
  type User,
} from "@/db/schema";
import { requireConversationAccess, validateResourceId } from "./access";
import {
  cleanupExpiredCallState,
  maybeCleanupExpiredCallState,
} from "./call-maintenance";
import { requireFeatureEnabled } from "./feature-access";
import {
  ApiError,
  requiredString,
} from "./http";
import {
  isUniqueConstraintError,
  requestFingerprint,
} from "./idempotency";

const RINGING_TTL_MS = 2 * 60 * 1_000;
const ACTIVE_TTL_MS = 4 * 60 * 60 * 1_000;
const SIGNAL_TTL_MS = 15 * 60 * 1_000;
const LIFECYCLE_EVENT_TTL_MS = 24 * 60 * 60 * 1_000;
const MAX_SIGNAL_EVENTS = 1_000;
const CALL_MODES = ["audio", "video"] as const;
const SIGNAL_TYPES = ["offer", "answer", "ice"] as const;

export type PublicCall = {
  id: string;
  conversationId: string;
  mode: Call["mode"];
  status: Call["status"];
  createdBy: string;
  createdAt: string;
  joinedAt: string | null;
  endedAt: string | null;
  expiresAt: string;
};

export type PublicCallParticipant = {
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  state: CallParticipant["state"];
  joinedAt: string | null;
  leftAt: string | null;
};

export type PublicCallEvent = {
  id: string;
  type: CallEvent["eventType"];
  fromUserId: string | null;
  toUserId: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
};

export type CallBundle = {
  call: PublicCall;
  participants: PublicCallParticipant[];
};

export type IceConfig = {
  iceServers: Array<{
    urls: string[];
    username?: string;
    credential?: string;
  }>;
};

export async function listActiveCalls(
  viewer: User,
): Promise<CallBundle[]> {
  await maybeCleanupExpiredCallState(getD1Binding(), viewer.tenantId);
  const rows = await getDb()
    .select({ callId: calls.id })
    .from(callParticipants)
    .innerJoin(
      calls,
      and(
        eq(calls.id, callParticipants.callId),
        eq(calls.tenantId, callParticipants.tenantId),
      ),
    )
    .innerJoin(
      members,
      and(
        eq(members.tenantId, calls.tenantId),
        eq(members.conversationId, calls.conversationId),
        eq(members.userId, viewer.id),
      ),
    )
    .where(
      and(
        eq(callParticipants.tenantId, viewer.tenantId),
        eq(callParticipants.userId, viewer.id),
        eq(callParticipants.activeKey, "active"),
        inArray(calls.status, ["ringing", "active"]),
        gt(calls.expiresAt, new Date().toISOString()),
      ),
    );
  return Promise.all(
    rows.map(({ callId }) => loadCallBundle(viewer, callId)),
  );
}

export async function startCall(
  viewer: User,
  conversationId: string,
  input: Record<string, unknown>,
  requestId: string,
): Promise<
  CallBundle & {
    iceConfig: IceConfig;
    cursor: string | null;
    deduplicated: boolean;
  }
> {
  await requireFeatureEnabled(viewer.tenantId, "calls");
  const access = await requireConversationAccess(
    viewer,
    conversationId,
    "post",
  );
  if (access.conversation.kind === "channel") {
    throw new ApiError(
      409,
      "CALL_REQUIRES_ONE_TO_ONE",
      "Calls are unavailable in channels.",
    );
  }
  const mode = parseEnum(input.mode, "mode", CALL_MODES);
  const clientNonce = requiredString(input.clientNonce, "clientNonce", {
    min: 8,
    max: 100,
  });
  if (!/^[A-Za-z0-9._:-]{8,100}$/u.test(clientNonce)) {
    throw new ApiError(
      400,
      "INVALID_FIELD",
      "clientNonce has an invalid format.",
    );
  }
  const requestHash = await requestFingerprint({
    version: 1,
    conversationId,
    mode,
  });
  const iceConfig = getIceConfig();
  await cleanupExpiredCallState(getD1Binding(), {
    tenantId: viewer.tenantId,
    deleteExpiredEvents: false,
  });
  const [nonceCall] = await getDb()
    .select()
    .from(calls)
    .where(
      and(
        eq(calls.tenantId, viewer.tenantId),
        eq(calls.createdBy, viewer.id),
        eq(calls.clientNonce, clientNonce),
      ),
    )
    .limit(1);
  if (nonceCall) {
    if (nonceCall.requestHash !== requestHash) {
      throw new ApiError(
        409,
        "IDEMPOTENCY_KEY_REUSED",
        "clientNonce was already used with a different call request.",
      );
    }
    const bundle = await loadCallBundle(viewer, nonceCall.id);
    return {
      ...bundle,
      iceConfig,
      cursor: null,
      deduplicated: true,
    };
  }

  const [existingActive] = await getDb()
    .select({ id: calls.id })
    .from(calls)
    .where(
      and(
        eq(calls.tenantId, viewer.tenantId),
        eq(calls.conversationId, conversationId),
        eq(calls.activeKey, "active"),
      ),
    )
    .limit(1);
  if (existingActive) {
    const bundle = await loadCallBundle(viewer, existingActive.id);
    return {
      ...bundle,
      iceConfig,
      cursor: null,
      deduplicated: true,
    };
  }

  const conversationMembers = await getDb()
    .select({ membership: members, user: users })
    .from(members)
    .innerJoin(
      users,
      and(
        eq(users.id, members.userId),
        eq(users.tenantId, members.tenantId),
      ),
    )
    .where(
      and(
        eq(members.tenantId, viewer.tenantId),
        eq(members.conversationId, conversationId),
        eq(users.status, "active"),
      ),
    );
  if (
    conversationMembers.length !== 2 ||
    !conversationMembers.some(({ user }) => user.id === viewer.id)
  ) {
    throw new ApiError(
      409,
      "CALL_REQUIRES_ONE_TO_ONE",
      "A call requires exactly two active conversation members.",
    );
  }
  const participantIds = conversationMembers.map(({ user }) => user.id);
  const busy = await getDb()
    .select({
      userId: callParticipants.userId,
      callId: callParticipants.callId,
    })
    .from(callParticipants)
    .where(
      and(
        eq(callParticipants.tenantId, viewer.tenantId),
        eq(callParticipants.activeKey, "active"),
        inArray(callParticipants.userId, participantIds),
      ),
    )
    .limit(1);
  if (busy.length) {
    throw new ApiError(
      409,
      "CALL_PARTICIPANT_BUSY",
      "One of the participants is already in another call.",
    );
  }

  const now = new Date().toISOString();
  const callId = `call_${crypto.randomUUID()}`;
  const eventId = `call_event_${crypto.randomUUID()}`;
  const eventExpiresAt = plusMs(now, LIFECYCLE_EVENT_TTL_MS);
  const callRow = {
    id: callId,
    tenantId: viewer.tenantId,
    conversationId,
    createdBy: viewer.id,
    mode,
    status: "ringing" as const,
    activeKey: "active",
    clientNonce,
    requestHash,
    createdAt: now,
    expiresAt: plusMs(now, RINGING_TTL_MS),
    updatedAt: now,
  } satisfies typeof calls.$inferInsert;
  const participantRows = participantIds.map((userId) => ({
    tenantId: viewer.tenantId,
    callId,
    userId,
    state: userId === viewer.id ? ("joined" as const) : ("invited" as const),
    activeKey: "active",
    joinedAt: userId === viewer.id ? now : null,
    createdAt: now,
    updatedAt: now,
  })) satisfies (typeof callParticipants.$inferInsert)[];
  const invitedUserId = participantRows.find(
    ({ state }) => state === "invited",
  )!.userId;
  const notificationRow = {
    id: `notification_${crypto.randomUUID()}`,
    tenantId: viewer.tenantId,
    recipientUserId: invitedUserId,
    conversationId,
    actorUserId: viewer.id,
    eventKind: "call" as const,
    entityId: callId,
    status: "pending" as const,
    attempts: 0,
    availableAt: now,
    createdAt: now,
    updatedAt: now,
  } satisfies typeof notificationOutbox.$inferInsert;
  try {
    const db = getDb();
    await db.batch([
      db.insert(calls).values(callRow),
      db.insert(callParticipants).values(participantRows),
      db.insert(notificationOutbox).values(notificationRow),
      db.insert(callEvents).values({
        id: eventId,
        tenantId: viewer.tenantId,
        callId,
        fromUserId: viewer.id,
        toUserId: null,
        eventType: "call.started",
        payloadJson: JSON.stringify({ mode }),
        createdAt: now,
        expiresAt: eventExpiresAt,
      }),
      db.insert(auditLog).values({
        id: `audit_${crypto.randomUUID()}`,
        tenantId: viewer.tenantId,
        actorId: viewer.id,
        action: "call.start",
        entityType: "call",
        entityId: callId,
        conversationId,
        metadataJson: JSON.stringify({
          requestId,
          mode,
          participantCount: 2,
        }),
        occurredAt: now,
      }),
    ]);
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      const recovered = await findRecoverableCall(
        viewer,
        conversationId,
        clientNonce,
        requestHash,
      );
      if (recovered) {
        return {
          ...(await loadCallBundle(viewer, recovered.id)),
          iceConfig,
          cursor: null,
          deduplicated: true,
        };
      }
      throw new ApiError(
        409,
        "CALL_PARTICIPANT_BUSY",
        "A participant or conversation already has an active call.",
      );
    }
    throw error;
  }
  return {
    ...(await loadCallBundle(viewer, callId)),
    iceConfig,
    cursor: encodeEventCursor({ id: eventId, createdAt: now }),
    deduplicated: false,
  };
}

export async function joinCall(
  viewer: User,
  callId: string,
  requestId: string,
): Promise<
  CallBundle & {
    iceConfig: IceConfig;
    cursor: string | null;
    deduplicated: boolean;
  }
> {
  await requireFeatureEnabled(viewer.tenantId, "calls");
  const access = await requireCallAccess(viewer, callId);
  const iceConfig = getIceConfig();
  if (access.call.status === "ended" || access.call.status === "expired") {
    throw new ApiError(410, "CALL_ENDED", "This call is no longer active.");
  }
  if (access.participant.state === "joined") {
    return {
      ...(await loadCallBundle(viewer, callId)),
      iceConfig,
      cursor: null,
      deduplicated: true,
    };
  }
  if (access.participant.state !== "invited") {
    throw new ApiError(409, "CALL_NOT_JOINABLE", "This call cannot be joined.");
  }

  const now = new Date().toISOString();
  const eventId = `call_event_${crypto.randomUUID()}`;
  const db = getDb();
  await db.batch([
    db
      .update(callParticipants)
      .set({ state: "joined", joinedAt: now, updatedAt: now })
      .where(
        and(
          eq(callParticipants.tenantId, viewer.tenantId),
          eq(callParticipants.callId, callId),
          eq(callParticipants.userId, viewer.id),
          eq(callParticipants.state, "invited"),
        ),
      ),
    db
      .update(calls)
      .set({
        status: "active",
        joinedAt: access.call.joinedAt ?? now,
        expiresAt: plusMs(now, ACTIVE_TTL_MS),
        updatedAt: now,
      })
      .where(
        and(
          eq(calls.tenantId, viewer.tenantId),
          eq(calls.id, callId),
          eq(calls.activeKey, "active"),
        ),
      ),
    db.insert(callEvents).values({
      id: eventId,
      tenantId: viewer.tenantId,
      callId,
      fromUserId: viewer.id,
      toUserId: null,
      eventType: "participant.joined",
      payloadJson: JSON.stringify({ userId: viewer.id }),
      createdAt: now,
      expiresAt: plusMs(now, LIFECYCLE_EVENT_TTL_MS),
    }),
    db.insert(auditLog).values({
      id: `audit_${crypto.randomUUID()}`,
      tenantId: viewer.tenantId,
      actorId: viewer.id,
      action: "call.join",
      entityType: "call",
      entityId: callId,
      conversationId: access.call.conversationId,
      metadataJson: JSON.stringify({ requestId }),
      occurredAt: now,
    }),
  ]);
  return {
    ...(await loadCallBundle(viewer, callId)),
    iceConfig,
    // A callee can have an offer queued before joining. Starting its event
    // stream from null guarantees that signal is not skipped.
    cursor: null,
    deduplicated: false,
  };
}

export async function listCallEvents(
  viewer: User,
  callId: string,
  cursorValue: string | null,
  limit: number,
): Promise<{
  call: PublicCall;
  events: PublicCallEvent[];
  cursor: string | null;
}> {
  // Authorize the caller before tenant-scoped maintenance, then reload the
  // lease so every poll reports state written by cleanup or another client.
  await requireCallAccess(viewer, callId, true);
  await maybeCleanupExpiredCallState(getD1Binding(), viewer.tenantId);
  let access = await requireCallAccess(viewer, callId, true);
  if (callLeaseIsPastDue(access.call)) {
    // The isolate-wide lazy-cleanup gate can have been consumed by another
    // tenant. Expire this tenant synchronously once its polled lease is due.
    await cleanupExpiredCallState(getD1Binding(), {
      tenantId: viewer.tenantId,
      deleteExpiredEvents: false,
    });
    access = await requireCallAccess(viewer, callId, true);
  }
  if (access.call.status === "expired" || callLeaseIsPastDue(access.call)) {
    const call = toPublicCall(access.call);
    throw new ApiError(
      410,
      "CALL_EXPIRED",
      "This call has expired.",
      { call },
    );
  }
  const cursor = cursorValue ? decodeEventCursor(cursorValue) : null;
  const rows = await getDb()
    .select()
    .from(callEvents)
    .where(
      and(
        eq(callEvents.tenantId, viewer.tenantId),
        eq(callEvents.callId, callId),
        gt(callEvents.expiresAt, new Date().toISOString()),
        or(eq(callEvents.toUserId, viewer.id), isNull(callEvents.toUserId)),
        cursor
          ? or(
              gt(callEvents.createdAt, cursor.createdAt),
              and(
                eq(callEvents.createdAt, cursor.createdAt),
                gt(callEvents.id, cursor.id),
              ),
            )
          : undefined,
      ),
    )
    .orderBy(asc(callEvents.createdAt), asc(callEvents.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return {
    call: toPublicCall(access.call),
    events: page.map(toPublicCallEvent),
    cursor:
      page.length > 0
        ? encodeEventCursor(page[page.length - 1]!)
        : cursorValue,
  };
}

function callLeaseIsPastDue(
  call: Pick<Call, "status" | "expiresAt">,
  now = Date.now(),
): boolean {
  return (
    (call.status === "ringing" || call.status === "active") &&
    Date.parse(call.expiresAt) <= now
  );
}

export async function relayCallSignal(
  viewer: User,
  callId: string,
  input: Record<string, unknown>,
  requestId: string,
): Promise<{ event: PublicCallEvent; cursor: string }> {
  await requireFeatureEnabled(viewer.tenantId, "calls");
  const access = await requireCallAccess(viewer, callId);
  if (
    !["ringing", "active"].includes(access.call.status) ||
    access.participant.state !== "joined"
  ) {
    throw new ApiError(
      409,
      "CALL_NOT_SIGNALABLE",
      "Join an active call before sending signaling data.",
    );
  }
  const signalType = parseEnum(input.type, "type", SIGNAL_TYPES);
  const toUserId = validateResourceId(
    requiredString(input.toUserId, "toUserId", { max: 100 }),
    "toUserId",
  );
  if (toUserId === viewer.id) {
    throw new ApiError(
      400,
      "INVALID_SIGNAL_TARGET",
      "Signaling data must target the other call participant.",
    );
  }
  const [target] = await getDb()
    .select()
    .from(callParticipants)
    .where(
      and(
        eq(callParticipants.tenantId, viewer.tenantId),
        eq(callParticipants.callId, callId),
        eq(callParticipants.userId, toUserId),
        inArray(callParticipants.state, ["invited", "joined"]),
      ),
    )
    .limit(1);
  if (!target) {
    throw new ApiError(
      404,
      "CALL_PARTICIPANT_NOT_FOUND",
      "Signal target is not an active call participant.",
    );
  }
  if (
    (signalType === "offer" && viewer.id !== access.call.createdBy) ||
    (signalType === "answer" && viewer.id === access.call.createdBy)
  ) {
    throw new ApiError(
      409,
      "INVALID_SIGNAL_DIRECTION",
      "Offer and answer direction does not match this call.",
    );
  }
  const payload = parseSignalPayload(signalType, input.payload);
  const payloadJson = JSON.stringify(payload);
  const payloadBytes = new TextEncoder().encode(payloadJson).byteLength;
  const signalCount = await getD1Binding()
    .prepare(
      `SELECT COUNT(*) AS value
       FROM call_events
       WHERE tenant_id = ?
         AND call_id = ?
         AND event_type LIKE 'signal.%'
         AND expires_at > ?`,
    )
    .bind(viewer.tenantId, callId, new Date().toISOString())
    .first<{ value: number }>();
  if (Number(signalCount?.value ?? 0) >= MAX_SIGNAL_EVENTS) {
    throw new ApiError(
      429,
      "SIGNAL_LIMIT_EXCEEDED",
      "This call has exceeded its signaling event limit.",
    );
  }

  const now = new Date().toISOString();
  const event = {
    id: `call_event_${crypto.randomUUID()}`,
    tenantId: viewer.tenantId,
    callId,
    fromUserId: viewer.id,
    toUserId,
    eventType: `signal.${signalType}` as
      | "signal.offer"
      | "signal.answer"
      | "signal.ice",
    payloadJson,
    createdAt: now,
    expiresAt: plusMs(now, SIGNAL_TTL_MS),
  } satisfies typeof callEvents.$inferInsert;
  const db = getDb();
  await db.batch([
    db.insert(callEvents).values(event),
    db.insert(auditLog).values({
      id: `audit_${crypto.randomUUID()}`,
      tenantId: viewer.tenantId,
      actorId: viewer.id,
      action: "call.signal.relay",
      entityType: "call",
      entityId: callId,
      conversationId: access.call.conversationId,
      metadataJson: JSON.stringify({
        requestId,
        type: signalType,
        toUserId,
        payloadBytes,
      }),
      occurredAt: now,
    }),
  ]);
  return {
    event: toPublicCallEvent(event as CallEvent),
    cursor: encodeEventCursor(event),
  };
}

export async function endCall(
  viewer: User,
  callId: string,
  requestId: string,
): Promise<CallBundle & { cursor: string; deduplicated: boolean }> {
  const access = await requireCallAccess(viewer, callId, true);
  if (access.call.status === "ended" || access.call.status === "expired") {
    return {
      ...(await loadCallBundle(viewer, callId)),
      cursor: await latestCallCursor(callId),
      deduplicated: true,
    };
  }
  const now = new Date().toISOString();
  const eventId = `call_event_${crypto.randomUUID()}`;
  const db = getDb();
  await db.batch([
    db
      .update(callParticipants)
      .set({
        state: "left",
        activeKey: null,
        leftAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(callParticipants.tenantId, viewer.tenantId),
          eq(callParticipants.callId, callId),
        ),
      ),
    db
      .update(calls)
      .set({
        status: "ended",
        activeKey: null,
        endedAt: now,
        expiresAt: now,
        updatedAt: now,
      })
      .where(
        and(eq(calls.tenantId, viewer.tenantId), eq(calls.id, callId)),
      ),
    db.insert(callEvents).values({
      id: eventId,
      tenantId: viewer.tenantId,
      callId,
      fromUserId: viewer.id,
      toUserId: null,
      eventType: "call.ended",
      payloadJson: JSON.stringify({ endedBy: viewer.id }),
      createdAt: now,
      expiresAt: plusMs(now, LIFECYCLE_EVENT_TTL_MS),
    }),
    db.insert(auditLog).values({
      id: `audit_${crypto.randomUUID()}`,
      tenantId: viewer.tenantId,
      actorId: viewer.id,
      action: "call.end",
      entityType: "call",
      entityId: callId,
      conversationId: access.call.conversationId,
      metadataJson: JSON.stringify({ requestId }),
      occurredAt: now,
    }),
  ]);
  return {
    ...(await loadCallBundle(viewer, callId)),
    cursor: encodeEventCursor({ id: eventId, createdAt: now }),
    deduplicated: false,
  };
}

async function requireCallAccess(
  viewer: User,
  callId: string,
  allowEnded = false,
): Promise<{ call: Call; participant: CallParticipant }> {
  validateResourceId(callId, "callId");
  const [access] = await getDb()
    .select({ call: calls, participant: callParticipants })
    .from(callParticipants)
    .innerJoin(
      calls,
      and(
        eq(calls.id, callParticipants.callId),
        eq(calls.tenantId, callParticipants.tenantId),
      ),
    )
    .where(
      and(
        eq(callParticipants.tenantId, viewer.tenantId),
        eq(callParticipants.callId, callId),
        eq(callParticipants.userId, viewer.id),
      ),
    )
    .limit(1);
  if (!access) {
    throw new ApiError(404, "CALL_NOT_FOUND", "Call not found.");
  }
  await requireConversationAccess(
    viewer,
    access.call.conversationId,
    "read",
  );
  if (
    !allowEnded &&
    (access.call.status === "ended" ||
      access.call.status === "expired" ||
      Date.parse(access.call.expiresAt) <= Date.now())
  ) {
    throw new ApiError(410, "CALL_ENDED", "This call is no longer active.");
  }
  return access;
}

async function loadCallBundle(
  viewer: User,
  callId: string,
): Promise<CallBundle> {
  const access = await requireCallAccess(viewer, callId, true);
  const participantRows = await getDb()
    .select({ participant: callParticipants, user: users })
    .from(callParticipants)
    .innerJoin(
      users,
      and(
        eq(users.id, callParticipants.userId),
        eq(users.tenantId, callParticipants.tenantId),
      ),
    )
    .where(
      and(
        eq(callParticipants.tenantId, viewer.tenantId),
        eq(callParticipants.callId, callId),
      ),
    );
  return {
    call: toPublicCall(access.call),
    participants: participantRows.map(({ participant, user }) => ({
      userId: user.id,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      state: participant.state,
      joinedAt: participant.joinedAt,
      leftAt: participant.leftAt,
    })),
  };
}

async function findRecoverableCall(
  viewer: User,
  conversationId: string,
  clientNonce: string,
  requestHash: string,
): Promise<Call | null> {
  const rows = await getDb()
    .select()
    .from(calls)
    .where(
      and(
        eq(calls.tenantId, viewer.tenantId),
        or(
          and(
            eq(calls.createdBy, viewer.id),
            eq(calls.clientNonce, clientNonce),
          ),
          and(
            eq(calls.conversationId, conversationId),
            eq(calls.activeKey, "active"),
          ),
        ),
      ),
    )
    .limit(2);
  const nonceCall = rows.find(
    (row) =>
      row.createdBy === viewer.id && row.clientNonce === clientNonce,
  );
  if (nonceCall && nonceCall.requestHash !== requestHash) {
    throw new ApiError(
      409,
      "IDEMPOTENCY_KEY_REUSED",
      "clientNonce was already used with a different call request.",
    );
  }
  return nonceCall ?? rows.find((row) => row.activeKey === "active") ?? null;
}

function getIceConfig(): IceConfig {
  const iceServers: IceConfig["iceServers"] = [
    { urls: ["stun:stun.l.google.com:19302"] },
  ];
  const urlsText = process.env.DCHAT_TURN_URLS?.trim() ?? "";
  const username = process.env.DCHAT_TURN_USERNAME?.trim() ?? "";
  const credential = process.env.DCHAT_TURN_CREDENTIAL ?? "";
  if (!urlsText && !username && !credential) return { iceServers };
  if (!urlsText || !username || !credential) {
    throw new ApiError(
      503,
      "TURN_CONFIG_INVALID",
      "TURN is partially configured for this deployment.",
    );
  }
  const urls = [
    ...new Set(
      urlsText
        .split(",")
        .map((url) => url.trim())
        .filter(Boolean),
    ),
  ];
  if (
    urls.length < 1 ||
    urls.length > 8 ||
    urls.some(
      (url) =>
        url.length > 500 ||
        !/^turns?:[^\s]+$/u.test(url) ||
        /[\u0000-\u001f\u007f]/u.test(url),
    ) ||
    username.length > 256 ||
    credential.length > 512 ||
    /[\u0000-\u001f\u007f]/u.test(username) ||
    /[\u0000-\u001f\u007f]/u.test(credential)
  ) {
    throw new ApiError(
      503,
      "TURN_CONFIG_INVALID",
      "TURN configuration is invalid.",
    );
  }
  iceServers.push({ urls, username, credential });
  return { iceServers };
}

function parseSignalPayload(
  type: (typeof SIGNAL_TYPES)[number],
  value: unknown,
): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ApiError(
      400,
      "INVALID_SIGNAL_PAYLOAD",
      "payload must be an object.",
    );
  }
  const payload = value as Record<string, unknown>;
  if (type === "offer" || type === "answer") {
    assertOnlyKeys(payload, ["sdp"]);
    const sdp = requiredString(payload.sdp, "payload.sdp", {
      min: 1,
      max: 24_576,
      trim: false,
    });
    return { sdp };
  }
  assertOnlyKeys(payload, [
    "candidate",
    "sdpMid",
    "sdpMLineIndex",
    "usernameFragment",
  ]);
  if (
    typeof payload.candidate !== "string" ||
    payload.candidate.length > 8_192 ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(
      payload.candidate,
    )
  ) {
    throw new ApiError(
      400,
      "INVALID_SIGNAL_PAYLOAD",
      "payload.candidate is invalid.",
    );
  }
  const sdpMid = optionalNullableString(payload.sdpMid, "payload.sdpMid", 256);
  const usernameFragment = optionalNullableString(
    payload.usernameFragment,
    "payload.usernameFragment",
    256,
  );
  const lineIndex = payload.sdpMLineIndex;
  if (
    lineIndex !== undefined &&
    lineIndex !== null &&
    (typeof lineIndex !== "number" ||
      !Number.isInteger(lineIndex) ||
      lineIndex < 0 ||
      lineIndex > 65_535)
  ) {
    throw new ApiError(
      400,
      "INVALID_SIGNAL_PAYLOAD",
      "payload.sdpMLineIndex is invalid.",
    );
  }
  return {
    candidate: payload.candidate,
    sdpMid,
    sdpMLineIndex: lineIndex ?? null,
    usernameFragment,
  };
}

function optionalNullableString(
  value: unknown,
  field: string,
  max: number,
): string | null {
  if (value === undefined || value === null) return null;
  if (
    typeof value !== "string" ||
    value.length > max ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new ApiError(400, "INVALID_SIGNAL_PAYLOAD", `${field} is invalid.`);
  }
  return value;
}

function assertOnlyKeys(
  payload: Record<string, unknown>,
  allowed: readonly string[],
): void {
  const unsupported = Object.keys(payload).find(
    (key) => !allowed.includes(key),
  );
  if (unsupported) {
    throw new ApiError(
      400,
      "INVALID_SIGNAL_PAYLOAD",
      `payload contains unsupported field ${unsupported}.`,
    );
  }
}

function toPublicCall(call: Call): PublicCall {
  return {
    id: call.id,
    conversationId: call.conversationId,
    mode: call.mode,
    status: call.status,
    createdBy: call.createdBy,
    createdAt: call.createdAt,
    joinedAt: call.joinedAt,
    endedAt: call.endedAt,
    expiresAt: call.expiresAt,
  };
}

function toPublicCallEvent(event: CallEvent): PublicCallEvent {
  return {
    id: event.id,
    type: event.eventType,
    fromUserId: event.fromUserId,
    toUserId: event.toUserId,
    payload: parseStoredPayload(event.payloadJson),
    createdAt: event.createdAt,
  };
}

function parseStoredPayload(value: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

async function latestCallCursor(callId: string): Promise<string> {
  const [latest] = await getDb()
    .select({ id: callEvents.id, createdAt: callEvents.createdAt })
    .from(callEvents)
    .where(eq(callEvents.callId, callId))
    .orderBy(desc(callEvents.createdAt), desc(callEvents.id))
    .limit(1);
  return latest ? encodeEventCursor(latest) : "";
}

function encodeEventCursor(value: { id: string; createdAt: string }): string {
  return btoa(JSON.stringify([value.createdAt, value.id]));
}

function decodeEventCursor(value: string): { id: string; createdAt: string } {
  try {
    const parsed: unknown = JSON.parse(atob(value));
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === "string" &&
      typeof parsed[1] === "string"
    ) {
      return { createdAt: parsed[0], id: parsed[1] };
    }
  } catch {
    // Stable API error below.
  }
  throw new ApiError(400, "INVALID_CURSOR", "cursor is invalid.");
}

function plusMs(value: string, milliseconds: number): string {
  return new Date(Date.parse(value) + milliseconds).toISOString();
}

function parseEnum<const T extends readonly string[]>(
  value: unknown,
  field: string,
  allowed: T,
): T[number] {
  const parsed = requiredString(value, field, { max: 20 });
  if (!allowed.includes(parsed)) {
    throw new ApiError(
      400,
      "INVALID_FIELD",
      `${field} has an unsupported value.`,
    );
  }
  return parsed as T[number];
}
