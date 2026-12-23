"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type {
  AdminOverview, AdminOverviewResponse, AdminFeatureFlag, FeatureFlagList, AdminUserView, InvitationListItem, ListAdminAuditResponse, ListAdminReportsResponse,
  ListAdminUsersResponse, ListInvitationsResponse, UserRole, UpdateAdminUserRequest,
} from "@d-chat/contracts";
import { createBackendAdapter, type BackendAdapterOptions, type BackendViewer } from "../backend";
import { AuditSection, ReportsSection, ResolveDialog, type ResolveRequest } from "./AdminConsole";
import { AdminChats } from "./AdminChats";
import styles from "./admin-console.module.css";

const sections = { overview: "Обзор", chats: "Чаты", reports: "Жалобы", audit: "Аудит", users: "Пользователи", invitations: "Приглашения", "feature-flags": "Функции" };
type Section = keyof typeof sections;
const roles: Record<UserRole, string> = {
  OWNER: "Владелец", ADMIN: "Администратор", EMPLOYEE: "Сотрудник",
  SUPPORT: "Поддержка", SECURITY_ADMIN: "Администратор безопасности", CUSTOMER: "Клиент",
};
const statuses = { ACTIVE: "Активен", INVITED: "Приглашён", SUSPENDED: "Приостановлен", REVOKED: "Доступ отозван" };
const invitationStates = { PENDING: "Ожидает", ACCEPTED: "Принято", REVOKED: "Отозвано", EXPIRED: "Истекло" };
const defaults = { query: "", status: "", role: "" };

export function NestAdmin(options: BackendAdapterOptions) {
  const [api] = useState(() => createBackendAdapter("nestjs", options));
  const [viewer, setViewer] = useState<BackendViewer | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    api.getSession().then(session => {
      if (!active) return;
      if (!session?.viewer.roles?.some(role => role === "owner" || role === "admin")) {
        window.location.replace("/");
        return;
      }
      setViewer(session.viewer);
    }).catch(() => {
      if (active) setError("Не удалось проверить доступ. Обновите страницу.");
    });
    return () => { active = false; };
  }, [api]);

  return <main className={styles.viewport}>
    <div className={styles.content}>
      {viewer && api.admin
        ? <Console viewer={viewer} request={api.admin} />
        : <p role="status">{error || "Проверяем доступ…"}</p>}
    </div>
  </main>;
}

function Console({ viewer, request }: {
  viewer: BackendViewer;
  request: (path: string, init?: RequestInit) => Promise<Response>;
}) {
  const [section, setSection] = useState<Section>("overview");
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [filter, setFilter] = useState(defaults);
  const [draft, setDraft] = useState("");
  const [reports, setReports] = useState<ListAdminReportsResponse["reports"]>([]);
  const [entries, setEntries] = useState<ListAdminAuditResponse["entries"]>([]);
  const [users, setUsers] = useState<AdminUserView[]>([]);
  const [invites, setInvites] = useState<InvitationListItem[]>([]);
  const [cursor, setCursor] = useState("");
  const [next, setNext] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [resolution, setResolution] = useState<ResolveRequest | null>(null);
  const [link, setLink] = useState("");
  const saving = useRef(false);
  const [flags, setFlags] = useState<AdminFeatureFlag[]>([]);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (section === "chats") return;
    const controller = new AbortController();
    const params = new URLSearchParams({ limit: "30" });
    if (filter.query) params.set(section === "audit" ? "action" : "q", filter.query);
    if (filter.role) params.set("role", filter.role);
    if (section === "users" && filter.status === "pending") params.set("approval", "pending");
    else if (filter.status) params.set("status", filter.status);
    if (cursor) params.set("cursor", cursor);
    const signal = controller.signal;
    const path = section === "invitations" ? "/invitations" : `/admin/${section}`;
    void request(section === "overview" || section === "feature-flags" ? path : path + "?" + params, { signal }).then(async response => {
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (signal.aborted) return;
      if (section === "overview") {
        const page = data as AdminOverviewResponse;
        if (!page?.overview?.counts || !Array.isArray(page.overview.featureFlags) || !Array.isArray(page.overview.recentAudit)) throw new Error();
        setOverview(page.overview);
      } else if (section === "feature-flags") {
        const page = data as FeatureFlagList;
        setFlags(Array.isArray(page?.flags) ? page.flags : []);
        setNext(null);
      } else if (section === "invitations") {
        const page = data as ListInvitationsResponse;
        setInvites(old => cursor ? [...old, ...page.items] : page.items);
        setNext(page.nextCursor);
      } else {
        const page = data as ListAdminReportsResponse | ListAdminAuditResponse | ListAdminUsersResponse;
        if ("reports" in page) setReports(old => cursor ? [...old, ...page.reports] : page.reports);
        if ("users" in page) setUsers(old => cursor
          ? Array.from(new Map([...old, ...page.users].map(user => [user.id, user])).values())
          : page.users);
        if ("entries" in page) setEntries(old => cursor ? [...old, ...page.entries] : page.entries);
        setNext(page.cursor);
      }
      setLoading(false);
    }).catch(() => {
      if (!signal.aborted) {
        if (section === "overview") setLoading(false);
        if (section === "feature-flags") {
          setFlags([]);
          setLoading(false);
        }
        setError("Не удалось загрузить раздел. Проверьте доступ и повторите запрос.");
      }
    });
    return () => controller.abort();
  }, [request, section, filter, cursor]);

  function reload(changes: Partial<typeof filter> = {}) {
    setNotice("");
    setError("");
    setLoading(true);
    setOverview(null);
    setCursor("");
    setNext(null);
    setFilter(old => ({ ...old, ...changes }));
  }

  async function mutate(path: string, method: "PATCH" | "DELETE" | "POST", body?: object) {
    if (saving.current) return;
    saving.current = true;
    setNotice("");
    setBusy(true);
    setError("");
    try {
      const result = await request(path, { method, body: body && JSON.stringify(body) });
      if (!result.ok) throw new Error();
      if (body && "enabled" in body) {
        const { flags: updated } = await result.json() as FeatureFlagList;
        if (updated?.length !== 4 || !updated.some(flag =>
          path === "/admin/feature-flags/" + flag.key && flag.enabled === body.enabled)) throw new Error();
        setFlags(updated);
        setNotice("Настройки функций сохранены.");
        return;
      }
      if (body && "approve" in body) {
        const data = await result.json() as { user?: AdminUserView };
        if (data.user?.status !== "ACTIVE" || path !== "/admin/users/" + data.user.id) throw new Error();
      }
      if (method === "POST") {
        const data = await result.json() as { invitation: { inviteUrl: string } };
        setLink(data.invitation.inviteUrl);
      }
      if (method === "DELETE") setLink("");
      setResolution(null);
      reload();
      if (body && "approve" in body) setNotice("Заявка одобрена. Пользователь может повторить вход.");
    } catch {
      setError("Не удалось сохранить изменение. Обновите список и проверьте права.");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  const shared = { phase: loading ? "loading" as const : "ready" as const, error: null, onRetry: () => reload() };
  const owner = viewer.roles?.includes("owner");
  return <>
    <div inert={Boolean(resolution)}>
      <nav className={styles.previewBar} aria-label="Центр управления">
        <Link href="/">← DChat</Link>
        {(Object.keys(sections) as Section[]).map(key => (
          <button key={key} disabled={busy} aria-current={section === key ? "page" : undefined}
            onClick={() => {
              if (key === "overview" && section === key) return;
              setLink("");
              setSection(key);
              setDraft("");
              reload(defaults);
            }}>{sections[key]}</button>
        ))}
      </nav>
      {section === "chats" && <AdminChats request={request} />}
      {section === "overview" && <section aria-busy={loading} className={styles.summary}>
        <div className={styles.previewBar}>
          <h1>Обзор</h1>
          {overview && <time dateTime={overview.generatedAt}>{new Date(overview.generatedAt).toLocaleString("ru-RU")}</time>}
          <button aria-disabled={loading} onClick={() => { if (!loading) reload(); }}>Обновить</button>
        </div>
        {loading && <p role="status">Загружаем сводку…</p>}
        {overview && <Overview data={overview} />}
      </section>}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error} <button onClick={() => reload()}>Повторить загрузку</button></p>}
      {section === "feature-flags" && <section aria-busy={loading || busy}>
        <h1>Функции организации</h1>
        {loading && <p role="status">Загружаем настройки…</p>}
        {busy && <p role="status">Сохраняем изменения…</p>}
        {!loading && !flags.length && !error && <p>Настройки недоступны</p>}
        {!loading && flags.map(flag => <article key={flag.key} className={styles.previewBar}>
          <div>
            <strong>{flag.name}</strong>
            <p>{flag.description}</p>
            {flag.enabled && !flag.effectiveEnabled && <small>Запись недоступна на этом стенде</small>}
          </div>
          <button type="button" role="switch" aria-label={flag.name} aria-checked={flag.enabled}
            aria-disabled={busy} onClick={() => {
              if (saving.current) return;
              const verb = flag.enabled ? "Отключить" : "Включить";
              if (window.confirm(verb + " «" + flag.name + "» для организации?")) {
                void mutate("/admin/feature-flags/" + flag.key, "PATCH", { enabled: !flag.enabled });
              }
            }}>
            {flag.enabled ? "Включено" : "Выключено"}
          </button>
        </article>)}
      </section>}
      {section === "reports" && <ReportsSection {...shared} reports={reports}
        status={filter.status} busyKey={busy ? "saving" : null}
        onStatus={status => reload({ status })}
        onReview={report => void mutate(`/admin/reports/${report.id}`, "PATCH", { status: "reviewing" })}
        onResolve={(report, status) => { setError(""); setResolution({ report, status }); }} />}
      {section === "audit" && <AuditSection {...shared} entries={entries}
        actionDraft={draft} onActionDraft={setDraft} onSearch={() => reload({ query: draft.trim() })} />}
      {(section === "users" || section === "invitations") && <>
        <h1>{sections[section]}</h1>
        <form className={styles.previewBar} onSubmit={event => { event.preventDefault(); reload({ query: draft.trim() }); }}>
          <input aria-label="Поиск" placeholder="Имя или email" maxLength={100} value={draft} onChange={event => setDraft(event.target.value)} />
          <select aria-label="Статус" value={filter.status} onChange={event => reload({ status: event.target.value })}>
            <option value="">Все статусы</option>
            {section === "users" && <option value="pending">Ожидают одобрения</option>}
            {Object.entries(section === "users" ? statuses : invitationStates).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
          </select>
          {section === "users" && <select aria-label="Роль" value={filter.role} onChange={event => reload({ role: event.target.value })}>
            <option value="">Все роли</option>
            {Object.entries(roles).map(([code, label]) => <option key={code} value={code}>{label}</option>)}
          </select>}
          <button>Найти</button>
        </form>
        {section === "invitations" && <form className={styles.previewBar} onSubmit={event => {
          event.preventDefault();
          const email = String(new FormData(event.currentTarget).get("email")).trim();
          setLink("");
          void mutate("/invitations", "POST", { email, expiresInHours: 72 });
        }}>
          <input name="email" type="email" placeholder="Email получателя" aria-label="Email получателя" required />
          <button disabled={busy}>Создать приглашение</button>
          {link && <><input aria-label="Ссылка приглашения" value={link} readOnly onFocus={event => event.target.select()} />
            <button type="button" onClick={() => setLink("")}>Скрыть ссылку</button></>}
        </form>}
        {loading && !error && <p role="status">Загружаем…</p>}
        {!loading && section === "users" && users.map(user => (
          <UserRow key={user.id + user.updatedAt} user={user} owner={Boolean(owner)}
            disabled={busy || viewer.id === user.id || (!owner && user.roles.some(role => role === "OWNER" || role === "ADMIN"))}
            save={patch => void mutate(`/admin/users/${user.id}`, "PATCH", patch)} />
        ))}
        {!loading && section === "invitations" && invites.map(invite => (
          <article key={invite.id} className={styles.previewBar}>
            <strong>{invite.email}</strong><span>{roles[invite.role]} · {invite.role}</span><span>{invitationStates[invite.status]}</span>
            <span>До {new Date(invite.expiresAt).toLocaleString("ru-RU")}</span>
            {invite.status === "PENDING" && <button disabled={busy} onClick={() => {
              if (window.confirm("Отозвать приглашение для " + invite.email + "?")) void mutate(`/invitations/${invite.id}`, "DELETE");
            }}>Отозвать</button>}
          </article>
        ))}
        {!loading && !(section === "users" ? users : invites).length && <p>{filter.status === "pending" ? "Нет заявок на одобрение" : "Ничего не найдено"}</p>}
      </>}
      {next && !loading && <button className={styles.primaryButton} disabled={busy} onClick={() => {
        setLoading(true);
        setCursor(next);
      }}>Показать ещё</button>}
    </div>
    {resolution && <ResolveDialog request={resolution} busy={busy} error={error || null}
      onClose={() => setResolution(null)}
      onSubmit={text => mutate(`/admin/reports/${resolution.report.id}`, "PATCH", { status: resolution.status, resolution: text })} />}
  </>;
}

function UserRow({ user, owner, disabled, save }: {
  user: AdminUserView;
  owner: boolean;
  disabled: boolean;
  save: (patch: UpdateAdminUserRequest) => void;
}) {
  const [selected, setSelected] = useState(user.roles);
  const [status, setStatus] = useState(user.status);
  const changed = selected.length !== user.roles.length || selected.some(role => !user.roles.includes(role));
  if (user.status === "INVITED" && user.oauthApproval?.eligible) {
    const providers = user.oauthApproval.providers.map(p => p === "github" ? "GitHub" : "Google").join(", ");
    return <article className={styles.previewBar}>
      <strong>{user.displayName}</strong><span>{user.email}</span>
      <span>{providers}</span>
      <span>{user.roles.map(role => roles[role]).join(", ")}</span>
      <button disabled={disabled} onClick={() => {
        if (window.confirm("Одобрить вход через " + providers + " для " + user.email + "?")) save({ approve: "oauth" });
      }}>Одобрить</button>
    </article>;
  }
  return <article className={styles.previewBar}>
    <strong>{user.displayName}</strong><span>{user.email}</span>
    <select aria-label={"Статус " + user.email} value={status} disabled={disabled || user.status === "INVITED"}
      onChange={event => setStatus(event.target.value as AdminUserView["status"])}>
      {Object.entries(statuses).map(([code, label]) => <option key={code} value={code} disabled={code === "INVITED"}>{label}</option>)}
    </select>
    {owner && !disabled && !user.roles.includes("CUSTOMER") ? <details>
      <summary>{selected.map(role => roles[role]).join(", ") || "Роли"}</summary>
      {(Object.keys(roles) as UserRole[]).filter(role => role !== "CUSTOMER").map(role => <label key={role}>
        <input type="checkbox" checked={selected.includes(role)} onChange={event =>
          setSelected(event.target.checked ? [...selected, role] : selected.filter(item => item !== role))} />
        {roles[role]}
      </label>)}
    </details> : <span>{user.roles.map(role => roles[role]).join(", ")}</span>}
    {!disabled && <button disabled={!selected.length || (!changed && status === user.status)} onClick={() => {
      const patch: UpdateAdminUserRequest = {};
      if (status !== user.status && status !== "INVITED") patch.status = status;
      if (changed) patch.roles = selected;
      if (window.confirm("Сохранить изменения для " + user.email + "? Активные сессии будут отозваны.")) save(patch);
    }}>Сохранить</button>}
  </article>;
}

const number = new Intl.NumberFormat("ru-RU");

function Overview({ data }: { data: AdminOverview }) {
  const { counts, featureFlags, recentAudit } = data;
  const groups = [
    { title: "Пользователи", rows: [
      ["Активные", counts.usersActive], ["Приглашены", counts.usersInvited],
      ["Приостановлены", counts.usersSuspended], ["Доступ отозван", counts.usersRevoked],
    ] },
    { title: "Общение", rows: [["Всего чатов", counts.chatsTotal], ["Сообщений за 24 часа", counts.messages24h]] },
    { title: "Приглашения", rows: [["Ожидают ответа", counts.invitesPending]] },
    { title: "Жалобы", rows: [["Открыты или на проверке", counts.reportsOpen]] },
  ] as const;
  return <>
    <div className={styles.metricGrid}>
      {groups.map(group => <article key={group.title} className={styles.metricCard}>
        <h2>{group.title}</h2>
        <dl>{group.rows.map(([label, count]) => <div key={label}>
          <dt>{label}</dt><dd>{number.format(count)}</dd>
        </div>)}</dl>
      </article>)}
    </div>
    <div className={styles.overviewSplit}>
      <section>
        <h2>Функции организации</h2>
        {!featureFlags.length && <p>Настройки недоступны</p>}
        {featureFlags.map(flag => <div key={flag.key} className={styles.auditPreview}>
          <div><strong>{flag.name}</strong>
            <small>{flag.enabled ? "Включено" : "Выключено"}
              {flag.enabled && !flag.effectiveEnabled && " · Запись недоступна на этом стенде"}
            </small>
          </div>
        </div>)}
      </section>
      <section>
        <h2>Последние события</h2>
        {!recentAudit.length && <p>Событий пока нет</p>}
        {recentAudit.map(entry => <div key={entry.id} className={styles.auditPreview}>
          <div><strong>{entry.action}</strong>
            <small>{entry.actorName ?? "Система"} · {new Date(entry.occurredAt).toLocaleString("ru-RU")}</small>
          </div>
        </div>)}
      </section>
    </div>
  </>;
}
