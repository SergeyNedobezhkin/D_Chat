"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft,
  Clock3,
  LoaderCircle,
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  RefreshCw,
  Video,
} from "lucide-react";
import type {
  CallHistoryItem,
  CallHistoryPage,
} from "@/lib/call-history-contract";
import styles from "./CallHistoryPanel.module.css";

type HistoryFilter =
  | "all"
  | "incoming"
  | "outgoing"
  | "missed"
  | "completed";

const FILTERS: Array<{ id: HistoryFilter; label: string }> = [
  { id: "all", label: "Все" },
  { id: "incoming", label: "Входящие" },
  { id: "outgoing", label: "Исходящие" },
  { id: "missed", label: "Пропущенные" },
  { id: "completed", label: "Состоявшиеся" },
];

type CallHistoryPanelProps = {
  active?: boolean;
  onBack?: () => void;
  onOpenConversation?: (conversationId: string) => void;
};

export function CallHistoryPanel({
  active = true,
  onBack,
  onOpenConversation,
}: CallHistoryPanelProps) {
  const [filter, setFilter] = useState<HistoryFilter>("all");
  const [calls, setCalls] = useState<CallHistoryItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  const requestHistory = useCallback(
    async (nextCursor: string | null, signal?: AbortSignal) => {
      const query = new URLSearchParams({ limit: "30" });
      if (nextCursor) query.set("cursor", nextCursor);
      if (filter === "incoming" || filter === "outgoing") {
        query.set("direction", filter);
      } else if (filter === "missed" || filter === "completed") {
        query.set("outcome", filter);
      }
      const response = await fetch(`/api/calls/history?${query.toString()}`, {
        credentials: "same-origin",
        cache: "no-store",
        headers: { accept: "application/json" },
        signal,
      });
      const payload = (await response.json().catch(() => ({}))) as Partial<
        CallHistoryPage
      > & { error?: { message?: string } };
      if (!response.ok || !Array.isArray(payload.calls)) {
        throw new Error(
          payload.error?.message ||
            `Call history API returned ${response.status}`,
        );
      }
      return {
        calls: payload.calls,
        cursor: typeof payload.cursor === "string" ? payload.cursor : null,
        hasMore: payload.hasMore === true,
      } satisfies CallHistoryPage;
    },
    [filter],
  );

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const loadFirstPage = async () => {
      setLoading(true);
      setError("");
      try {
        const page = await requestHistory(null, controller.signal);
        if (controller.signal.aborted) return;
        setCalls(page.calls);
        setCursor(page.cursor);
        setHasMore(page.hasMore);
      } catch (loadError) {
        if (loadError instanceof DOMException && loadError.name === "AbortError") {
          return;
        }
        setError(
          loadError instanceof Error
            ? loadError.message
            : "Не удалось загрузить историю звонков",
        );
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void loadFirstPage();
    return () => controller.abort();
  }, [active, reloadKey, requestHistory]);

  const loadMore = async () => {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    setError("");
    try {
      const page = await requestHistory(cursor);
      setCalls((current) => [
        ...current,
        ...page.calls.filter(
          (item) => !current.some((existing) => existing.id === item.id),
        ),
      ]);
      setCursor(page.cursor);
      setHasMore(page.hasMore);
    } catch (loadError) {
      setError(
        loadError instanceof Error
          ? loadError.message
          : "Не удалось загрузить следующие звонки",
      );
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <section className={styles.panel} aria-labelledby="call-history-title">
      <header className={styles.header}>
        <div className={styles.headerLead}>
          {onBack && (
            <button
              type="button"
              className={styles.back}
              onClick={onBack}
              aria-label="Вернуться к чатам"
            >
              <ArrowLeft size={19} aria-hidden="true" />
            </button>
          )}
          <div>
            <span className={styles.eyebrow}>Связь</span>
            <h2 id="call-history-title">Звонки</h2>
          </div>
        </div>
        <button
          type="button"
          className={styles.refresh}
          onClick={() => setReloadKey((value) => value + 1)}
          disabled={loading}
          aria-label="Обновить историю звонков"
        >
          <RefreshCw size={18} aria-hidden="true" />
        </button>
      </header>

      <div className={styles.filters} role="tablist" aria-label="Тип звонков">
        {FILTERS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={filter === item.id}
            className={filter === item.id ? styles.activeFilter : undefined}
            onClick={() => setFilter(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className={styles.state} role="status">
          <LoaderCircle className={styles.spin} size={22} aria-hidden="true" />
          Загружаем историю…
        </div>
      ) : error && calls.length === 0 ? (
        <div className={styles.state} role="alert">
          <strong>История временно недоступна</strong>
          <span>{error}</span>
          <button type="button" onClick={() => setReloadKey((value) => value + 1)}>
            Повторить
          </button>
        </div>
      ) : calls.length === 0 ? (
        <div className={styles.state} role="status">
          <Phone size={24} aria-hidden="true" />
          <strong>Здесь появятся звонки</strong>
          <span>Входящие, исходящие и пропущенные вызовы будут собраны вместе.</span>
        </div>
      ) : (
        <>
          <ul className={styles.list} aria-label="История звонков">
            {calls.map((call) => (
              <li key={call.id}>
                <button
                  type="button"
                  className={styles.call}
                  onClick={() => onOpenConversation?.(call.conversation.id)}
                >
                  <span className={styles.avatar} aria-hidden="true">
                    {initialsFor(call.peer.displayName)}
                  </span>
                  <span className={styles.copy}>
                    <strong>{call.peer.displayName}</strong>
                    <span className={call.outcome === "missed" ? styles.missed : undefined}>
                      <CallDirectionIcon call={call} />
                      {callLabel(call)}
                      {call.mode === "video" && <Video size={13} aria-label="Видео" />}
                    </span>
                  </span>
                  <span className={styles.meta}>
                    <time dateTime={call.startedAt}>{formatCallTime(call.startedAt)}</time>
                    {call.durationMs !== null && (
                      <small>
                        <Clock3 size={12} aria-hidden="true" />
                        {formatCallDuration(call.durationMs)}
                      </small>
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {error && (
            <p className={styles.inlineError} role="alert">
              {error}
            </p>
          )}
          {hasMore && cursor && (
            <button
              type="button"
              className={styles.more}
              onClick={() => void loadMore()}
              disabled={loadingMore}
            >
              {loadingMore ? "Загрузка…" : "Показать ещё"}
            </button>
          )}
        </>
      )}
    </section>
  );
}

function CallDirectionIcon({ call }: { call: CallHistoryItem }) {
  if (call.outcome === "missed") {
    return <PhoneMissed size={14} aria-hidden="true" />;
  }
  return call.direction === "incoming" ? (
    <PhoneIncoming size={14} aria-hidden="true" />
  ) : (
    <PhoneOutgoing size={14} aria-hidden="true" />
  );
}

function callLabel(call: CallHistoryItem): string {
  if (call.outcome === "missed") return "Пропущенный";
  if (call.outcome === "unanswered") return "Без ответа";
  if (call.outcome === "ongoing") return "Идёт сейчас";
  return call.direction === "incoming" ? "Входящий" : "Исходящий";
}

function initialsFor(value: string): string {
  return value
    .trim()
    .split(/\s+/u)
    .slice(0, 2)
    .map((part) => part[0]?.toLocaleUpperCase("ru") ?? "")
    .join("") || "?";
}

function formatCallTime(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  return new Intl.DateTimeFormat("ru-RU", {
    ...(sameDay ? {} : { day: "2-digit", month: "short" }),
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function formatCallDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1_000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}
