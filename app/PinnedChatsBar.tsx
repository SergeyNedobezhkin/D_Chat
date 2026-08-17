"use client";

import Image from "next/image";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Pin,
  PinOff,
  Plus,
  Search,
  X,
} from "lucide-react";
import {
  type CSSProperties,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import styles from "./PinnedChatsBar.module.css";

export type PinnedChatSummary = {
  id: string;
  title: string;
  initials: string;
  avatarUrl?: string | null;
  color: string;
  online?: boolean;
  unread: number;
  preview: string;
};

type Props = {
  conversations: PinnedChatSummary[];
  pinnedConversationIds: string[];
  selectedConversationId?: string;
  disabled?: boolean;
  onOpenConversation: (conversationId: string) => void;
  onUpdatePinnedConversationIds: (
    conversationIds: string[],
  ) => Promise<void>;
};

const accentByColor: Record<string, string> = {
  blue: "#4f7ee8",
  violet: "#7758e8",
  mint: "#1d9c83",
  rose: "#d0527b",
  amber: "#c78132",
  slate: "#64748b",
  system: "#6256c7",
};

const focusableSelector = [
  "button:not([disabled])",
  "input:not([disabled])",
  "[href]",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

export function PinnedChatsBar({
  conversations,
  pinnedConversationIds,
  selectedConversationId,
  disabled = false,
  onOpenConversation,
  onUpdatePinnedConversationIds,
}: Props) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const triggerRef = useRef<HTMLButtonElement>(null);
  const pickerRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const savingRef = useRef(saving);

  const conversationById = useMemo(
    () => new Map(conversations.map((conversation) => [conversation.id, conversation])),
    [conversations],
  );
  const pinned = useMemo(
    () =>
      pinnedConversationIds
        .map((conversationId) => conversationById.get(conversationId))
        .filter((conversation): conversation is PinnedChatSummary =>
          Boolean(conversation),
        ),
    [conversationById, pinnedConversationIds],
  );
  const normalizedQuery = query.trim().toLocaleLowerCase("ru");
  const available = useMemo(
    () =>
      conversations.filter(
        (conversation) =>
          !pinnedConversationIds.includes(conversation.id) &&
          (!normalizedQuery ||
            `${conversation.title} ${conversation.preview}`
              .toLocaleLowerCase("ru")
              .includes(normalizedQuery)),
      ),
    [conversations, normalizedQuery, pinnedConversationIds],
  );

  useEffect(() => {
    savingRef.current = saving;
  }, [saving]);

  useEffect(() => {
    if (!pickerOpen) return;
    const opener = triggerRef.current;
    closeButtonRef.current?.focus();
    const keepFocusInsidePicker = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (!savingRef.current) setPickerOpen(false);
        return;
      }
      if (event.key !== "Tab") return;

      const picker = pickerRef.current;
      if (!picker) return;
      const focusable = Array.from(
        picker.querySelectorAll<HTMLElement>(focusableSelector),
      ).filter(
        (element) =>
          !element.hasAttribute("disabled") && element.getClientRects().length > 0,
      );
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!first || !last) {
        event.preventDefault();
        picker.focus();
        return;
      }

      const activeElement = document.activeElement;
      if (event.shiftKey) {
        if (activeElement === first || !picker.contains(activeElement)) {
          event.preventDefault();
          last.focus();
        }
      } else if (activeElement === last || !picker.contains(activeElement)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", keepFocusInsidePicker);
    return () => {
      document.removeEventListener("keydown", keepFocusInsidePicker);
      window.requestAnimationFrame(() => opener?.focus());
    };
  }, [pickerOpen]);

  const updatePins = async (nextIds: string[]) => {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      await onUpdatePinnedConversationIds(nextIds);
    } catch (updateError) {
      setError(
        updateError instanceof Error
          ? updateError.message
          : "Не удалось сохранить закреплённые чаты",
      );
    } finally {
      setSaving(false);
    }
  };

  const movePin = (conversationId: string, delta: -1 | 1) => {
    const index = pinnedConversationIds.indexOf(conversationId);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= pinnedConversationIds.length) return;
    const next = [...pinnedConversationIds];
    [next[index], next[target]] = [next[target]!, next[index]!];
    void updatePins(next);
  };

  return (
    <section className={styles.root} aria-labelledby="pinned-chats-title">
      <div className={styles.heading}>
        <span id="pinned-chats-title">
          <Pin size={13} aria-hidden="true" />
          Закреплённые
        </span>
        <small>{pinned.length}/8</small>
      </div>

      <div className={styles.rail}>
        <button
          ref={triggerRef}
          type="button"
          className={styles.addShortcut}
          onClick={() => {
            setQuery("");
            setError("");
            setPickerOpen(true);
          }}
          disabled={disabled}
          aria-label="Настроить закреплённые чаты"
        >
          <span aria-hidden="true">
            <Plus size={19} />
          </span>
          <small>Добавить</small>
        </button>

        {pinned.map((conversation) => (
          <button
            type="button"
            key={conversation.id}
            className={`${styles.chatShortcut} ${
              conversation.id === selectedConversationId ? styles.active : ""
            }`}
            style={
              {
                "--pin-accent": accentByColor[conversation.color] ?? "#6256c7",
              } as CSSProperties
            }
            onClick={() => onOpenConversation(conversation.id)}
            aria-label={`Открыть закреплённый чат ${conversation.title}`}
          >
            <span className={styles.avatar} aria-hidden="true">
              {conversation.avatarUrl ? (
                <Image
                  src={conversation.avatarUrl}
                  alt=""
                  fill
                  sizes="46px"
                  unoptimized
                />
              ) : (
                conversation.initials
              )}
              {conversation.online ? <i className={styles.online} /> : null}
              {conversation.unread > 0 ? (
                <b className={styles.unread}>
                  {conversation.unread > 99 ? "99+" : conversation.unread}
                </b>
              ) : null}
            </span>
            <small>{conversation.title}</small>
          </button>
        ))}

        {pinned.length === 0 ? (
          <p className={styles.emptyHint}>
            Любимые диалоги всегда будут под рукой
          </p>
        ) : null}
      </div>

      {pickerOpen && typeof document !== "undefined"
        ? createPortal(
            <div
              className={styles.backdrop}
              role="presentation"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget && !saving) {
                  setPickerOpen(false);
                }
              }}
            >
              <section
                ref={pickerRef}
                className={styles.picker}
                role="dialog"
                aria-modal="true"
                aria-labelledby="pinned-chat-picker-title"
                aria-describedby="pinned-chat-picker-description"
                tabIndex={-1}
              >
            <header>
              <span className={styles.pickerIcon} aria-hidden="true">
                <Pin size={18} />
              </span>
              <div>
                <h2 id="pinned-chat-picker-title">Закреплённые чаты</h2>
                <p id="pinned-chat-picker-description">
                  До восьми диалогов — порядок сохранится на всех устройствах.
                </p>
              </div>
              <button
                ref={closeButtonRef}
                type="button"
                className={styles.close}
                onClick={() => setPickerOpen(false)}
                disabled={saving}
                aria-label="Закрыть"
              >
                <X size={18} />
              </button>
            </header>

            {pinned.length > 0 ? (
              <div className={styles.section}>
                <div className={styles.sectionTitle}>
                  <strong>На главном экране</strong>
                  <span>Меняйте порядок стрелками</span>
                </div>
                <div className={styles.list}>
                  {pinned.map((conversation, index) => (
                    <article className={styles.row} key={`pinned-${conversation.id}`}>
                      <MiniAvatar conversation={conversation} />
                      <span className={styles.rowCopy}>
                        <strong>{conversation.title}</strong>
                        <small>{conversation.preview || "Открыть переписку"}</small>
                      </span>
                      <span className={styles.orderControls}>
                        <button
                          type="button"
                          onClick={() => movePin(conversation.id, -1)}
                          disabled={saving || index === 0}
                          aria-label={`Переместить ${conversation.title} выше`}
                        >
                          <ArrowUp size={15} />
                        </button>
                        <button
                          type="button"
                          onClick={() => movePin(conversation.id, 1)}
                          disabled={saving || index === pinned.length - 1}
                          aria-label={`Переместить ${conversation.title} ниже`}
                        >
                          <ArrowDown size={15} />
                        </button>
                        <button
                          type="button"
                          className={styles.remove}
                          onClick={() =>
                            void updatePins(
                              pinnedConversationIds.filter(
                                (conversationId) => conversationId !== conversation.id,
                              ),
                            )
                          }
                          disabled={saving}
                          aria-label={`Открепить ${conversation.title}`}
                        >
                          <PinOff size={15} />
                        </button>
                      </span>
                    </article>
                  ))}
                </div>
              </div>
            ) : null}

            <div className={styles.section}>
              <div className={styles.sectionTitle}>
                <strong>Добавить чат</strong>
                <span>{pinned.length >= 8 ? "Достигнут лимит" : "Выберите из списка"}</span>
              </div>
              <label className={styles.search}>
                <Search size={16} aria-hidden="true" />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Поиск по чатам"
                  aria-label="Поиск чата для закрепления"
                />
                {query ? (
                  <button type="button" onClick={() => setQuery("")} aria-label="Очистить поиск">
                    <X size={14} />
                  </button>
                ) : null}
              </label>
              <div className={`${styles.list} ${styles.availableList}`}>
                {available.map((conversation) => (
                  <button
                    type="button"
                    className={styles.availableRow}
                    key={`available-${conversation.id}`}
                    onClick={() =>
                      void updatePins([...pinnedConversationIds, conversation.id])
                    }
                    disabled={saving || pinnedConversationIds.length >= 8}
                  >
                    <MiniAvatar conversation={conversation} />
                    <span className={styles.rowCopy}>
                      <strong>{conversation.title}</strong>
                      <small>{conversation.preview || "Открыть переписку"}</small>
                    </span>
                    <span className={styles.addIcon} aria-hidden="true">
                      {saving ? <Check size={15} /> : <Plus size={16} />}
                    </span>
                  </button>
                ))}
                {available.length === 0 ? (
                  <p className={styles.emptyList}>
                    {normalizedQuery
                      ? "По этому запросу чаты не найдены"
                      : pinned.length > 0
                        ? "Все доступные чаты уже закреплены"
                        : "Пока нет доступных чатов"}
                  </p>
                ) : null}
              </div>
            </div>

            {error ? <p className={styles.error} role="alert">{error}</p> : null}
              </section>
            </div>,
            document.body,
          )
        : null}
    </section>
  );
}

function MiniAvatar({ conversation }: { conversation: PinnedChatSummary }) {
  return (
    <span
      className={styles.miniAvatar}
      style={
        {
          "--pin-accent": accentByColor[conversation.color] ?? "#6256c7",
        } as CSSProperties
      }
      aria-hidden="true"
    >
      {conversation.avatarUrl ? (
        <Image src={conversation.avatarUrl} alt="" fill sizes="42px" unoptimized />
      ) : (
        conversation.initials
      )}
    </span>
  );
}
