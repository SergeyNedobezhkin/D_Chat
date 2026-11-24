"use client";

import Image from "next/image";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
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

type HistoryFilter = "all" | "missed";

const FILTERS: Array<{ id: HistoryFilter; label: string }> = [
  { id: "all", label: "Все" },
  { id: "missed", label: "Пропущенные" },
];

type CallHistoryPanelProps = {
  active?: boolean;
  onBack?: () => void;
  onOpenConversation?: (conversationId: string) => void;
  onCall?: (conversationId: string, mode: "audio" | "video") => void;
  callDisabled?: boolean;
};

export function CallHistoryPanel({
  active = true,
  onBack,
  onOpenConversation,
  onCall,
  callDisabled = false,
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
      if (filter === "missed") query.set("outcome", "missed");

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

  const callGroups = useMemo(() => groupCallsByDay(calls), [calls]);

  const selectFilter = (nextFilter: HistoryFilter) => {
    if (nextFilter === filter) return;
    setCalls([]);
    setCursor(null);
    setHasMore(false);
    setError("");
    setFilter(nextFilter);
  };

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
    <section
      className={styles.panel}
      aria-labelledby="call-history-title"
      aria-busy={loading}
    >
      <header className={styles.header}>
        <div className={styles.headerLead}>
          {onBack && (
            <button
              type="button"
              className={styles.iconButton}
              onClick={onBack}
              aria-label="Вернуться к чатам"
            >
              <ArrowLeft size={20} aria-hidden="true" />
            </button>
          )}
          <div className={styles.heading}>
            <h2 id="call-history-title">Звонки</h2>
            <p>Недавние аудио- и видеовызовы</p>
          </div>
        </div>
        <button
          type="button"
          className={styles.iconButton}
          onClick={() => setReloadKey((value) => value + 1)}
          disabled={loading}
          aria-label="Обновить историю звонков"
        >
          <RefreshCw
            className={loading ? styles.spin : undefined}
            size={18}
            aria-hidden="true"
          />
        </button>
      </header>

      <div className={styles.filters} role="group" aria-label="Фильтр звонков">
        {FILTERS.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={filter === item.id}
            className={filter === item.id ? styles.activeFilter : undefined}
            onClick={() => selectFilter(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className={styles.loadingState} role="status">
          <LoaderCircle className={styles.spin} size={22} aria-hidden="true" />
          Загружаем звонки…
        </div>
      ) : error && calls.length === 0 ? (
        <div className={styles.emptyState} role="alert">
          <span className={styles.emptyIcon} aria-hidden="true">
            <Phone size={22} />
          </span>
          <strong>Не удалось показать звонки</strong>
          <span>Проверьте подключение и попробуйте ещё раз.</span>
          <button type="button" onClick={() => setReloadKey((value) => value + 1)}>
            Повторить
          </button>
        </div>
      ) : calls.length === 0 ? (
        <div className={styles.emptyState} role="status">
          <span className={styles.emptyIcon} aria-hidden="true">
            {filter === "missed" ? <PhoneMissed size={22} /> : <Phone size={22} />}
          </span>
          <strong>
            {filter === "missed" ? "Нет пропущенных" : "Звонков пока нет"}
          </strong>
          <span>
            {filter === "missed"
              ? "Отлично — вы ответили на все входящие."
              : "После первого вызова история появится здесь."}
          </span>
        </div>
      ) : (
        <div className={styles.history} aria-live="polite">
          {callGroups.map((group) => (
            <section
              className={styles.dayGroup}
              key={group.key}
              aria-labelledby={`call-day-${group.key}`}
            >
              <h3 id={`call-day-${group.key}`}>{group.label}</h3>
              <ul className={styles.list} aria-label={`Звонки: ${group.label}`}>
                {group.calls.map((call) => (
                  <li key={call.id} className={styles.callRow}>
                    <button
                      type="button"
                      className={styles.call}
                      onClick={() => onOpenConversation?.(call.conversation.id)}
                      aria-label={callAriaLabel(call)}
                    >
                      <CallAvatar call={call} />
                      <span className={styles.copy}>
                        <strong>{call.peer.displayName}</strong>
                        <span
                          className={`${styles.summary} ${outcomeClassName(call)}`}
                        >
                          <CallDirectionIcon call={call} />
                          <span>{callSummary(call)}</span>
                        </span>
                      </span>
                      <span className={styles.meta}>
                        <time dateTime={call.startedAt}>
                          {formatCallTime(call.startedAt)}
                        </time>
                        <small className={outcomeClassName(call)}>
                          {callMeta(call)}
                        </small>
                      </span>
                    </button>
                    {onCall && (
                      <button type="button" className={styles.callback} disabled={callDisabled} onClick={() => onCall(call.conversation.id, call.mode)} aria-label={`${call.mode === "video" ? "Видеозвонок" : "Позвонить"}: ${call.peer.displayName}`}>
                        {call.mode === "video" ? <Video size={20} /> : <Phone size={20} />}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {error && (
            <p className={styles.inlineError} role="alert">
              Не удалось загрузить продолжение истории.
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
        </div>
      )}
    </section>
  );
}

function CallAvatar({ call }: { call: CallHistoryItem }) {
  return (
    <span className={styles.avatarWrap} aria-hidden="true">
      <span className={styles.avatar}>
        {call.peer.avatarUrl ? (
          <Image
            src={call.peer.avatarUrl}
            alt=""
            fill
            sizes="48px"
            unoptimized
          />
        ) : (
          initialsFor(call.peer.displayName)
        )}
      </span>
      <span className={styles.modeBadge}>
        {call.mode === "video" ? <Video size={11} /> : <Phone size={11} />}
      </span>
    </span>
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

function callSummary(call: CallHistoryItem): string {
  const direction = call.direction === "incoming" ? "Входящий" : "Исходящий";
  const mode = call.mode === "video" ? "видеозвонок" : "аудиозвонок";
  return `${direction} ${mode}`;
}

function outcomeLabel(call: CallHistoryItem): string {
  if (call.outcome === "missed") return "пропущен";
  if (call.outcome === "unanswered") return "без ответа";
  if (call.outcome === "ongoing") return "идёт сейчас";
  return "завершён";
}

function callMeta(call: CallHistoryItem): string {
  if (call.outcome === "ongoing") return "Сейчас";
  if (call.outcome === "missed") return "Пропущен";
  if (call.outcome === "unanswered") return "Без ответа";
  if (call.durationMs !== null) return formatCallDuration(call.durationMs);
  return "Завершён";
}

function outcomeClassName(call: CallHistoryItem): string {
  if (call.outcome === "missed") return styles.missed;
  if (call.outcome === "ongoing") return styles.ongoing;
  if (call.outcome === "unanswered") return styles.unanswered;
  return styles.completed;
}

function callAriaLabel(call: CallHistoryItem): string {
  const duration =
    call.durationMs === null
      ? ""
      : `, длительность ${formatCallDurationAccessible(call.durationMs)}`;
  return `${call.peer.displayName}, ${callSummary(call)}, ${outcomeLabel(
    call,
  )}, ${formatCallDateTime(call.startedAt)}${duration}. Открыть чат`;
}

function initialsFor(value: string): string {
  return (
    value
      .trim()
      .split(/\s+/u)
      .slice(0, 2)
      .map((part) => part[0]?.toLocaleUpperCase("ru") ?? "")
      .join("") || "?"
  );
}

function groupCallsByDay(calls: CallHistoryItem[]): Array<{
  key: string;
  label: string;
  calls: CallHistoryItem[];
}> {
  const groups = new Map<string, CallHistoryItem[]>();
  for (const call of calls) {
    const key = localDayKey(call.startedAt);
    const current = groups.get(key) ?? [];
    current.push(call);
    groups.set(key, current);
  }
  return [...groups.entries()].map(([key, groupedCalls]) => ({
    key,
    label: formatCallDay(groupedCalls[0]?.startedAt ?? ""),
    calls: groupedCalls,
  }));
}

function localDayKey(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "unknown";
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

function formatCallDay(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "Ранее";
  const today = startOfLocalDay(new Date());
  const target = startOfLocalDay(date);
  const difference = Math.round((today.getTime() - target.getTime()) / 86_400_000);
  if (difference === 0) return "Сегодня";
  if (difference === 1) return "Вчера";
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
    ...(date.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
}

function startOfLocalDay(value: Date): Date {
  return new Date(value.getFullYear(), value.getMonth(), value.getDate());
}

function formatCallTime(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  return new Intl.DateTimeFormat("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function formatCallDateTime(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "время неизвестно";
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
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

function formatCallDurationAccessible(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1_000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) return `${seconds} сек.`;
  if (seconds === 0) return `${minutes} мин.`;
  return `${minutes} мин. ${seconds} сек.`;
}
