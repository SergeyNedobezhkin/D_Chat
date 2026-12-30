import type { Socket } from "socket.io-client";
import type { BackendAdapter } from "./backend";
import {
  CLIENT_EVENTS,
  SERVER_EVENTS,
  type ConnectionReadyEvent,
  type MessageReadEvent,
} from "../packages/contracts/src/realtime";
import { notice, delay } from "./realtime-state";

export type Phase =
  | "connecting"
  | "live"
  | "reconnecting"
  | "offline"
  | "fallback";
export const labels: Record<Phase, string> = {
  connecting: "Подключение",
  live: "На связи",
  reconnecting: "Переподключение",
  offline: "Нет сети",
  fallback: "Обновление по HTTP",
};

export function startRealtime(
  api: BackendAdapter,
  viewer: string,
  state: (s: Phase) => void,
  rooms: () => string[],
  reconcile: (
    signal: AbortSignal,
    changed: Set<string>,
    full: boolean,
  ) => Promise<boolean>,
  ownRead: (chat: string, message: string) => void,
) {
  let socket: Socket | undefined,
    stopped = false,
    connecting = false,
    ready = false,
    busy = false,
    dirty = false,
    full = true;
  let retry = 0,
    epoch = 0,
    joined = new Set<string>(),
    changes = new Set<string>();
  let countdown = 0,
    deadline = 0,
    poll = 0,
    debounce = 0;
  let request: AbortController | undefined, sync: AbortController | undefined;
  let roomRetry = 0,
    roomPaused = false;
  const lifetime = new AbortController();
  const signal = lifetime.signal;
  const status = (s: Phase) => {
    if (!stopped) state(s);
  };
  function close() {
    epoch++;
    ready = false;
    connecting = false;
    full = true;
    window.clearTimeout(deadline);
    window.clearTimeout(countdown);
    countdown = 0;
    roomPaused = false;
    request?.abort();
    sync?.abort();
    window.clearTimeout(roomRetry);
    joined = new Set();
    socket?.removeAllListeners();
    socket?.disconnect();
    socket = undefined;
  }
  function stop() {
    stopped = true;
    lifetime.abort();
    close();
    window.clearTimeout(poll);
    window.clearTimeout(debounce);
  }
  function failure(code = 0) {
    close();
    if (stopped) return;
    if (!navigator.onLine) {
      status("offline");
      return;
    }
    if (code === 401 || code === 409) {
      status("fallback");
      stop();
      return;
    }
    status(retry > 0 || code >= 400 ? "fallback" : "reconnecting");
    schedule();
    if (!code || code === 429 || code >= 500)
      countdown = window.setTimeout(() => {
        countdown = 0;
        void connect();
      }, delay(retry++));
  }
  function schedule(all = false) {
    if (stopped) return;
    full ||= all;
    dirty = true;
    if (!busy && !debounce)
      debounce = window.setTimeout(() => {
        debounce = 0;
        void refresh();
      }, 120);
  }
  async function membership(s: Socket, valid: () => boolean) {
    const desired = new Set(rooms());
    let remaining = 12;
    const later = (ms: number) => {
      window.clearTimeout(roomRetry);
      roomPaused = true;
      roomRetry = window.setTimeout(() => {
        roomPaused = false;
        schedule(true);
      }, ms);
      return false;
    };
    const change = async (id: string, join: boolean) => {
      if (!valid()) return false;
      if (--remaining < 0) return later(30000);
      const ack = await s
        .timeout(4000)
        .emitWithAck(
          join ? CLIENT_EVENTS.CHAT_JOIN : CLIENT_EVENTS.CHAT_LEAVE,
          { chatId: id },
        );
      if (!valid()) return;
      if (ack?.error?.code === "RATE_LIMITED")
        return later(
          Math.min(
            60000,
            Math.max(1000, (ack.error.retryAfterSeconds || 30) * 1000),
          ),
        );
      if (!ack?.ok || ack.data?.chatId !== id) throw Error("Room unavailable");
      if (join) joined.add(id);
      else joined.delete(id);
      return true;
    };
    for (const id of joined)
      if (!desired.has(id) && !(await change(id, false))) return false;
    for (const id of desired)
      if (!joined.has(id) && !(await change(id, true))) return false;
    return true;
  }
  async function refresh() {
    if (stopped || busy || !navigator.onLine) return;
    busy = true;
    dirty = false;
    const current = epoch,
      valid = () => current === epoch && !stopped;
    const pending = changes;
    changes = new Set();
    const all = full;
    full = false;
    const s = ready ? socket : undefined;
    let success = false;
    try {
      const complete = s && !roomPaused && (await membership(s, valid));
      if (!valid()) return;
      sync = new AbortController();
      const caughtUp = await reconcile(
        AbortSignal.any([signal, sync.signal, AbortSignal.timeout(20000)]),
        pending,
        all,
      );
      if (!valid()) return;
      if (s) {
        retry = 0;
        status(complete && caughtUp ? "live" : "fallback");
      }
      success = !!complete && caughtUp;
    } catch (error) {
      full = true;
      if (valid()) {
        if (error instanceof Response && [401, 409].includes(error.status)) {
          failure(error.status);
          return;
        }
        if (s) failure();
        else status("fallback");
      }
    } finally {
      busy = false;
      window.clearTimeout(poll);
      if (!stopped) {
        if (dirty) schedule();
        poll = window.setTimeout(
          () => schedule(true),
          ready && success ? 20000 : 1500,
        );
      }
    }
  }
  async function connect() {
    if (stopped || connecting || socket || countdown) return;
    if (!navigator.onLine) {
      status("offline");
      return;
    }
    if (!api.realtimeTicket || !window.WebSocket) {
      status("fallback");
      schedule();
      return;
    }
    sync?.abort();
    connecting = true;
    const current = ++epoch;
    const valid = () => current === epoch && !stopped;
    request = new AbortController();
    status(retry ? "reconnecting" : "connecting");
    deadline = window.setTimeout(() => {
      if (valid()) failure();
    }, 8500);
    try {
      const res = await api.realtimeTicket(request.signal);
      if (!valid()) return;
      if (!res.ok) {
        failure(res.status);
        return;
      }
      const { ticket, origin, userId, tenantId } = (await res.json()) as {
        ticket: string;
        origin: string;
        userId: string;
        tenantId: string;
      };
      const { io } = await import("socket.io-client");
      if (!valid()) return;
      if (
        userId !== viewer ||
        !tenantId ||
        !/^[-_a-zA-Z0-9]{43}$/.test(ticket) ||
        new URL(origin).origin !== origin ||
        !/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
      ) {
        failure(403);
        return;
      }
      const s = (socket = io(origin + "/chat", {
        path: "/socket.io/",
        autoConnect: false,
        forceNew: true,
        reconnection: false,
        transports: ["websocket"],
        auth: { ticket, userId, tenantId },
      }));
      const lost = () => {
        if (valid()) failure();
      };
      s.on("connect_error", lost)
        .on("disconnect", lost)
        .on(SERVER_EVENTS.ERROR, lost);
      s.on(SERVER_EVENTS.READY, (r: ConnectionReadyEvent) => {
        if (!valid() || ready) return;
        if (
          r?.tenantId !== tenantId ||
          r.userId !== viewer ||
          !Number.isFinite(Date.parse(r.serverTime))
        )
          return lost();
        s.auth = {};
        ready = true;
        window.clearTimeout(deadline);
        schedule(true);
      });
      function notify(raw: unknown, kind: "created" | "read") {
        if (!valid() || !ready) return;
        const id = notice(raw, tenantId, joined, kind);
        if (id) {
          if (kind === "read") {
            const event = raw as MessageReadEvent;
            if (event.userId === viewer) ownRead(id, event.messageId);
          }
          changes.add(id);
          schedule();
        }
      }
      s.on(SERVER_EVENTS.MESSAGE_CREATED, (event) => notify(event, "created"));
      s.on(SERVER_EVENTS.MESSAGE_READ, (event) => notify(event, "read"));
      s.connect();
    } catch {
      if (valid()) failure();
    }
  }
  const wake = () => {
    if (!document.hidden) {
      schedule(true);
      void connect();
    }
  };
  window.addEventListener("online", wake, { signal });
  window.addEventListener(
    "offline",
    () => {
      close();
      status("offline");
    },
    { signal },
  );
  window.addEventListener("focus", wake, { signal });
  document.addEventListener("visibilitychange", wake, { signal });
  const unregister = api.onRealtimeStop?.(stop);
  void connect();
  return {
    dispose() {
      unregister?.();
      stop();
    },
    update: () => schedule(true),
  };
}
