import type { MessageReadEvent, MessageCreatedEvent } from "@d-chat/contracts";

type Row = {
  id: string;
  createdAt?: string;
  clientMessageId?: string | null;
  own?: boolean;
};
export function mergeHistory<T extends Row>(current: T[], updates: T[]) {
  const rows = new Map([...current, ...updates].map((m) => [m.id, m]));
  const confirmed = new Set(
    Array.from(rows.values())
      .filter((m) => m.own && m.clientMessageId && !m.id.startsWith("local-"))
      .map((m) => m.clientMessageId),
  );
  return Array.from(rows.values())
    .filter(
      (m) =>
        !m.id.startsWith("local-") ||
        !confirmed.has(m.id.replace(/^local-(?:forward-)?/, "")),
    )
    .sort((a, b) => {
      if (!a.createdAt || !b.createdAt)
        return Number(!!b.createdAt) - Number(!!a.createdAt);
      return (
        Date.parse(a.createdAt) - Date.parse(b.createdAt) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      );
    });
}
type Page<T> = { messages: T[]; cursor: string | null };
// Only advance the anchor after a contiguous chain. Never use an optimistic
// send response as the next anchor: it could hide a gap during disconnection.
export async function recover<T extends { id: string }>(
  fetchPage: (cursor: string | null) => Promise<Page<T>>,
  anchor?: string,
  resume: string | null = null,
) {
  let cursor: string | null = resume;
  const seen = new Set<string>();
  const messages: T[] = [];
  for (let n = 0; n < 8; n++) {
    const page: Page<T> = await fetchPage(cursor);
    messages.unshift(...page.messages);
    if (
      !page.cursor ||
      (anchor !== undefined && page.messages.some((m) => m.id === anchor))
    )
      return { messages, cursor: page.cursor, complete: true };
    if (seen.has(page.cursor) || page.cursor === resume)
      throw Error("History gap");
    seen.add(page.cursor);
    cursor = page.cursor;
  }
  return { messages, cursor, complete: false };
}
export function delay(attempt: number) {
  return Math.min(
    30000,
    Math.floor(500 * 2 ** Math.min(6, attempt) * (1 + Math.random())),
  );
}
const uuid = (x: unknown) =>
  typeof x === "string" &&
  /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(x);
const date = (x: unknown) =>
  typeof x === "string" && Number.isFinite(Date.parse(x));
export function notice(
  raw: unknown,
  tenant: string,
  rooms: Set<string>,
  kind: "created" | "read",
) {
  if (!raw || typeof raw !== "object") return null;
  if (kind === "read") {
    const r = raw as MessageReadEvent;
    return r.tenantId === tenant &&
      rooms.has(r.chatId) &&
      uuid(r.chatId) &&
      uuid(r.userId) &&
      uuid(r.messageId) &&
      date(r.readAt)
      ? r.chatId
      : null;
  }
  const m = (raw as MessageCreatedEvent).message;
  if (
    !m ||
    m.tenantId !== tenant ||
    !rooms.has(m.chatId) ||
    !uuid(m.chatId) ||
    !uuid(m.id) ||
    !date(m.createdAt) ||
    ![
      m.clientMessageId,
      m.senderId,
      m.replyToMessageId,
      m.forwardedFromMessageId,
    ].every((v) => v === null || uuid(v)) ||
    ![m.editedAt, m.deletedAt].every((v) => v === null || date(v)) ||
    !(m.text === null || typeof m.text === "string") ||
    !Array.isArray(m.reactions) ||
    !m.metadata ||
    typeof m.metadata !== "object" ||
    !["TEXT", "SYSTEM", "FILE", "IMAGE", "VOICE", "VIDEO"].includes(m.kind)
  )
    return null;
  return m.chatId;
}

// Per viewer. The server counts only messages strictly after lastReadAt,
// which is the target's createdAt, not the receipt's wall-clock readAt.
export class ReadProgress {
  private through = new Map<string, number>();
  private revisions = new Map<string, number>();
  version = 0;

  invalidate(chat: string) {
    this.revisions.set(chat, ++this.version);
  }

  covers(chat: string, createdAt?: string | null) {
    return (
      !!createdAt &&
      Date.parse(createdAt) <= (this.through.get(chat) ?? -Infinity)
    );
  }

  confirm(chat: string, createdAt: string) {
    if (!date(createdAt) || this.covers(chat, createdAt)) return false;
    this.through.set(chat, Date.parse(createdAt));
    this.invalidate(chat);
    return true;
  }

  project<
    T extends {
      id: string;
      latestId?: string | null;
      latestAt?: string | null;
      unread: number;
    },
  >(row: T, started: number) {
    if (row.latestId && this.covers(row.id, row.latestAt))
      return { ...row, unread: 0 };
    // An aggregate straddling a read can include both old and new messages.
    // Ask for another authoritative list instead of guessing the difference.
    return (this.revisions.get(row.id) ?? 0) > started ? null : row;
  }
}
