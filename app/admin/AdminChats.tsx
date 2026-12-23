import type { AdminChatList, AdminChatListItem, ChatScope, ChatType } from "@d-chat/contracts";
import { useEffect, useRef, useState } from "react";
import styles from "./admin-console.module.css";

const types: Record<ChatType, string> = {
  DIRECT: "Личный", GROUP: "Группа", CHANNEL: "Канал", CLIENT: "Клиентский",
};
const scopes: Record<ChatScope, string> = { INTERNAL: "Внутренний", EXTERNAL: "Внешний" };
const defaults = { q: "", type: "", scope: "" };
const format = new Intl.NumberFormat("ru-RU");
const date = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "medium" });

export function AdminChats({ request }: { request: (path: string, init?: RequestInit) => Promise<Response> }) {
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState({ ...defaults, cursor: "" });
  const [items, setItems] = useState<AdminChatListItem[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const active = useRef<AbortController | null>(null);

  function load(filters: typeof defaults, cursor = "") {
    active.current?.abort();
    setLoading(true);
    setFailed(false);
    if (!cursor) {
      setItems([]);
      setNext(null);
    }
    setQuery({ ...filters, cursor });
  }

  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    const params = new URLSearchParams({ limit: "30" });
    for (const [key, value] of Object.entries(query)) if (value) params.set(key, value);
    void request("/admin/chats?" + params, { signal }).then(async response => {
      if (!response.ok) throw new Error();
      const page = await response.json() as AdminChatList;
      if (signal.aborted) return;
      if (!Array.isArray(page.chats) || !(page.cursor === null || typeof page.cursor === "string")) throw new Error();
      setItems(old => {
        const rows = new Map((query.cursor ? old : []).map(row => [row.id, row]));
        for (const row of page.chats) rows.set(row.id, row);
        return [...rows.values()];
      });
      setNext(page.cursor);
      setLoading(false);
    }).catch(() => {
      if (signal.aborted) return;
      setFailed(true);
      setLoading(false);
    });
    return () => controller.abort();
  }, [query, request]);

  return <section className={styles.catalog} aria-busy={loading}>
    <h1>Чаты</h1>
    <form className={styles.previewBar} onSubmit={event => {
      event.preventDefault();
      load({ ...query, q: draft.trim() });
    }}>
      <input type="search" aria-label="Название чата" placeholder="Поиск по названию" maxLength={100}
        value={draft} onChange={event => setDraft(event.target.value)} />
      <button type="submit">Найти</button>
      <select aria-label="Тип чата" value={query.type}
        onChange={event => load({ ...query, q: draft.trim(), type: event.target.value })}>
        <option value="">Все типы</option>
        {Object.entries(types).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
      <select aria-label="Область чата" value={query.scope}
        onChange={event => load({ ...query, q: draft.trim(), scope: event.target.value })}>
        <option value="">Все области</option>
        {Object.entries(scopes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
      <button type="button" onClick={() => { setDraft(""); load(defaults); }}>Сбросить</button>
      <button type="button" aria-disabled={loading} onClick={() => { if (!loading) load(query); }}>Обновить</button>
    </form>
    <div className={styles.catalogList}>
      {items.map(chat => <article key={chat.id}>
        <h2>{chat.title || "Без названия"}</h2>
        <p>{types[chat.type]} · {scopes[chat.scope]}</p>
        <dl>
          <div><dt>Участники</dt><dd>{format.format(chat.memberCount)}</dd></div>
          <div><dt>Сообщения</dt><dd>{format.format(chat.messageCount)}</dd></div>
          <div><dt>Последнее сообщение</dt><dd>{chat.lastMessageAt ? date.format(new Date(chat.lastMessageAt)) : "Сообщений нет"}</dd></div>
          <div><dt>Создан</dt><dd>{date.format(new Date(chat.createdAt))}</dd></div>
          <div><dt>Обновлён</dt><dd>{date.format(new Date(chat.updatedAt))}</dd></div>
        </dl>
      </article>)}
    </div>
    {loading && <p role="status">Загружаем чаты…</p>}
    {!loading && !failed && !items.length && <p role="status">{query.q || query.type || query.scope
      ? "По этим условиям чаты не найдены" : "Чатов пока нет"}</p>}
    {failed && <div role="alert" className={styles.previewBar}>
      Не удалось загрузить чаты. <button onClick={() => load(query, query.cursor)}>Повторить</button>
    </div>}
    {next && !failed && <div className={styles.previewBar}>
      <button aria-disabled={loading} onClick={() => { if (!loading) load(query, next); }}>Загрузить ещё</button>
    </div>}
  </section>;
}
