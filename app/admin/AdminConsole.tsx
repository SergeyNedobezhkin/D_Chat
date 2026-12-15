"use client";

import {
  Activity,
  Archive,
  ArrowLeft,
  BadgeCheck,
  Ban,
  BellRing,
  BookOpenCheck,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  CircleDot,
  Copy,
  Eye,
  FileWarning,
  Fingerprint,
  Flag,
  Gauge,
  Inbox,
  KeyRound,
  Link2,
  LoaderCircle,
  LockKeyhole,
  Menu,
  MessageSquareMore,
  Network,
  Plus,
  RadioTower,
  RefreshCw,
  Search,
  Settings2,
  Shield,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  TerminalSquare,
  ToggleLeft,
  ToggleRight,
  Trash2,
  UserPlus,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import styles from "./admin-console.module.css";
import { lockBodyScroll } from "../body-scroll-lock";

type AdminSection =
  | "overview"
  | "users"
  | "chats"
  | "invitations"
  | "reports"
  | "flags"
  | "audit";

type UserRole = "owner" | "admin" | "manager" | "member" | "auditor" | "guest";
type UserStatus = "active" | "invited" | "disabled";
type ChatStatus = "active" | "archived" | "locked";
type ReportStatus = "open" | "reviewing" | "resolved" | "dismissed";

type Viewer = {
  id?: string;
  displayName: string;
  email: string;
  role?: UserRole;
};

type OverviewCounts = {
  usersActive: number;
  usersDisabled: number;
  chatsActive: number;
  invitesPending: number;
  reportsOpen: number;
  messages24h: number;
};

type AdminUser = {
  id: string;
  email: string;
  displayName: string;
  avatarUrl?: string | null;
  role: UserRole;
  accountType: "internal" | "customer";
  status: UserStatus;
  lastSeenAt?: string | null;
  createdAt: string;
};

type AdminChat = {
  id: string;
  title: string;
  kind: "direct" | "group" | "channel" | "customer";
  roomType: "chat" | "meeting";
  status: ChatStatus;
  securityLevel: "standard" | "confidential" | "restricted";
  memberCount: number;
  messageCount: number;
  lastMessageAt?: string | null;
  createdAt: string;
};

type AdminInvitation = {
  id: string;
  email: string;
  displayName?: string | null;
  role?: UserRole;
  tenantRole?: UserRole;
  accountType: "internal" | "customer";
  status: "pending" | "accepted" | "revoked" | "expired";
  expiresAt: string;
  createdAt: string;
  invitedByName?: string | null;
  inviteUrl?: string;
};

type AdminReport = {
  id: string;
  reason: string;
  details?: string | null;
  status: ReportStatus;
  resolution?: string | null;
  createdAt: string;
  updatedAt?: string | null;
  message: {
    id: string;
    body: string;
    conversationId: string;
  };
  reporter: {
    id?: string;
    displayName?: string | null;
    email?: string | null;
  };
};

type AdminFeatureFlag = {
  key: string;
  name?: string | null;
  description?: string | null;
  enabled: boolean;
  scope?: string | null;
  updatedAt?: string | null;
};

type AuditEntry = {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  actorId?: string | null;
  actorName?: string | null;
  actorEmail?: string | null;
  occurredAt: string;
  metadata?: unknown;
  metadataJson?: string | null;
};

type Overview = {
  counts: OverviewCounts;
  featureFlags: AdminFeatureFlag[];
  recentAudit: AuditEntry[];
};

type LoadPhase = "idle" | "loading" | "ready" | "error";

type ConfirmRequest = {
  title: string;
  description: string;
  confirmLabel: string;
  tone?: "default" | "danger";
  action: () => Promise<void>;
};

type InviteResult = {
  inviteUrl: string;
  invitation: AdminInvitation;
};

export type ResolveRequest = {
  report: AdminReport;
  status: "resolved" | "dismissed";
};

type NavItem = {
  id: AdminSection;
  label: string;
  caption: string;
  icon: LucideIcon;
};

const navItems: NavItem[] = [
  { id: "overview", label: "Обзор", caption: "Состояние системы", icon: Gauge },
  { id: "users", label: "Пользователи", caption: "Роли и доступ", icon: Users },
  { id: "chats", label: "Чаты", caption: "Диалоги и группы", icon: MessageSquareMore },
  { id: "invitations", label: "Приглашения", caption: "Ссылки доступа", icon: UserPlus },
  { id: "reports", label: "Модерация", caption: "Жалобы", icon: ShieldAlert },
  { id: "flags", label: "Возможности", caption: "Функции продукта", icon: SlidersHorizontal },
  { id: "audit", label: "Журнал аудита", caption: "История изменений", icon: BookOpenCheck },
];

const roleOptions: UserRole[] = [
  "owner",
  "admin",
  "manager",
  "member",
  "auditor",
  "guest",
];

const roleLabels: Record<UserRole, string> = {
  owner: "Владелец",
  admin: "Администратор",
  manager: "Менеджер",
  member: "Участник",
  auditor: "Аудитор",
  guest: "Гость",
};

const userStatusLabels: Record<UserStatus, string> = {
  active: "Активен",
  invited: "Не активирован",
  disabled: "Отключён",
};

const chatStatusLabels: Record<ChatStatus, string> = {
  active: "Активен",
  archived: "В архиве",
  locked: "Заблокирован",
};

const reportStatusLabels: Record<ReportStatus, string> = {
  open: "Новая",
  reviewing: "На проверке",
  resolved: "Решена",
  dismissed: "Отклонена",
};

const reportReasonLabels: Record<string, string> = {
  spam: "Спам", harassment: "Оскорбления и травля", sensitive: "Нежелательный контент",
  data_leak: "Утечка данных", other: "Другая причина",
};

const chatKindLabels: Record<AdminChat["kind"], string> = {
  direct: "Диалог",
  group: "Группа",
  channel: "Канал",
  customer: "Группа",
};

const securityLabels: Record<AdminChat["securityLevel"], string> = {
  standard: "Стандарт",
  confidential: "Конфиденциально",
  restricted: "Ограничено",
};

class ApiError extends Error {
  status: number;
  requestId: string | null;

  constructor(status: number, message: string, requestId: string | null) {
    super(message);
    this.status = status;
    this.requestId = requestId;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    cache: "no-store",
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  const body: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const errorValue = isRecord(body) && isRecord(body.error) ? body.error : null;
    const message =
      readString(errorValue?.message) ??
      (response.status === 401
        ? "Сессия не найдена или истекла."
        : response.status === 403
          ? "Для этого раздела нужна роль владельца или администратора."
          : "Не удалось выполнить запрос.");
    const requestId = isRecord(body) ? readString(body.requestId) : null;
    throw new ApiError(response.status, message, requestId);
  }

  return body as T;
}

function formatNumber(value: number | null | undefined): string {
  return typeof value === "number" ? new Intl.NumberFormat("ru-RU").format(value) : "—";
}

function formatDate(value: string | null | undefined, includeTime = true): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "—";
  return new Intl.DateTimeFormat("ru-RU", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    ...(includeTime ? { hour: "2-digit", minute: "2-digit" } : {}),
  }).format(date);
}

function formatRelative(value: string | null | undefined): string {
  if (!value) return "Нет активности";
  const time = new Date(value).valueOf();
  if (Number.isNaN(time)) return "Нет активности";
  const deltaMinutes = Math.round((time - Date.now()) / 60_000);
  const formatter = new Intl.RelativeTimeFormat("ru-RU", { numeric: "auto" });
  if (Math.abs(deltaMinutes) < 60) return formatter.format(deltaMinutes, "minute");
  const hours = Math.round(deltaMinutes / 60);
  if (Math.abs(hours) < 24) return formatter.format(hours, "hour");
  return formatter.format(Math.round(hours / 24), "day");
}

function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0])
      .join("")
      .toUpperCase() || "D"
  );
}

function humanizeAction(action: string): string {
  const labels: Record<string, string> = {
    "admin.user.update": "Доступ пользователя изменён",
    "admin.chat.status": "Статус чата изменён",
    "admin.feature_flag.update": "Возможность продукта изменена",
    "admin.report.update": "Жалоба обработана",
    "invitation.revoke": "Приглашение отозвано",
    "auth.login": "Вход в аккаунт",
    "auth.local.login": "Вход в аккаунт",
    "auth.local.owner_recovery": "Доступ владельца восстановлен",
    "profile.updated": "Профиль обновлён",
    "profile.avatar.updated": "Фото профиля обновлено",
    "profile.avatar.deleted": "Фото профиля удалено",
    "auth.register": "Аккаунт создан",
    "conversation.read": "Чат открыт",
    "conversation.create": "Чат создан",
    "conversation.update": "Чат обновлён",
    "message.send": "Сообщение отправлено",
    "message.report": "Сообщение отмечено",
    "invitation.issue": "Приглашение создано",
    "invitation.accept": "Приглашение принято",
    "profile.update": "Профиль обновлён",
    "call.start": "Звонок начат",
    "call.end": "Звонок завершён",
    "demo.bootstrap": "Пространство подготовлено",
  };
  if (labels[action]) return labels[action];
  return action
    .replace(/[._:-]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function invitationRole(invitation: AdminInvitation): UserRole {
  return invitation.role ?? invitation.tenantRole ?? "member";
}

function queryString(values: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value) params.set(key, value);
  }
  const query = params.toString();
  return query ? `?${query}` : "";
}

const dialogFocusableSelector = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

function useModalFocus(
  onClose: () => void,
  closeBlocked = false,
  enabled = true,
): React.RefObject<HTMLElement | null> {
  const dialogRef = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  const closeBlockedRef = useRef(closeBlocked);

  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);
  useEffect(() => {
    closeBlockedRef.current = closeBlocked;
  }, [closeBlocked]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !enabled) return;
    const activeDialog: HTMLElement = dialog;
    const previousFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const focusable = () =>
      Array.from(
        activeDialog.querySelectorAll<HTMLElement>(dialogFocusableSelector),
      ).filter((element) => element.getAttribute("aria-hidden") !== "true" && element.getClientRects().length > 0);
    // Wait for the mobile drawer's visibility/inert styles to commit before focus.
    const focusFrame = window.requestAnimationFrame(() => (focusable()[0] ?? activeDialog).focus());
    const unlockBodyScroll = lockBodyScroll();

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        if (!closeBlockedRef.current) {
          event.preventDefault();
          closeRef.current();
        }
        return;
      }
      if (event.key !== "Tab") return;
      const elements = focusable();
      if (!elements.length) {
        event.preventDefault();
        activeDialog.focus();
        return;
      }
      const first = elements[0]!;
      const last = elements[elements.length - 1]!;
      if (
        event.shiftKey &&
        (document.activeElement === first ||
          !activeDialog.contains(document.activeElement))
      ) {
        event.preventDefault();
        last.focus();
      } else if (
        !event.shiftKey &&
        (document.activeElement === last ||
          !activeDialog.contains(document.activeElement))
      ) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      window.cancelAnimationFrame(focusFrame);
      unlockBodyScroll();
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [enabled]);

  return dialogRef;
}

export function AdminConsole({ initialViewer }: { initialViewer: Viewer | null }) {
  const [activeSection, setActiveSection] = useState<AdminSection>("overview");
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false);
  const [compactNavigation, setCompactNavigation] = useState(false);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [usersCursor, setUsersCursor] = useState<string | null>(null);
  const [chats, setChats] = useState<AdminChat[]>([]);
  const [chatsCursor, setChatsCursor] = useState<string | null>(null);
  const [invitations, setInvitations] = useState<AdminInvitation[]>([]);
  const [invitationsCursor, setInvitationsCursor] = useState<string | null>(null);
  const [reports, setReports] = useState<AdminReport[]>([]);
  const [reportsCursor, setReportsCursor] = useState<string | null>(null);
  const [flags, setFlags] = useState<AdminFeatureFlag[]>([]);
  const [auditEntries, setAuditEntries] = useState<AuditEntry[]>([]);
  const [auditCursor, setAuditCursor] = useState<string | null>(null);
  const [phase, setPhase] = useState<LoadPhase>("loading");
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: string; error: boolean } | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const [inviteDialogOpen, setInviteDialogOpen] = useState(false);
  const [inviteResult, setInviteResult] = useState<InviteResult | null>(null);
  const [resolveRequest, setResolveRequest] = useState<ResolveRequest | null>(null);
  const [viewer, setViewer] = useState<Viewer | null>(initialViewer);

  const [userSearchDraft, setUserSearchDraft] = useState("");
  const [userQuery, setUserQuery] = useState("");
  const [userStatus, setUserStatus] = useState("");
  const [userRole, setUserRole] = useState("");
  const [chatSearchDraft, setChatSearchDraft] = useState("");
  const [chatQuery, setChatQuery] = useState("");
  const [chatStatus, setChatStatus] = useState("");
  const [chatKind, setChatKind] = useState("");
  const [inviteSearchDraft, setInviteSearchDraft] = useState("");
  const [inviteQuery, setInviteQuery] = useState("");
  const [inviteStatus, setInviteStatus] = useState("");
  const [reportStatus, setReportStatus] = useState("");
  const [auditActionDraft, setAuditActionDraft] = useState("");
  const [auditAction, setAuditAction] = useState("");

  const requestSequence = useRef(0);
  const contentRef = useRef<HTMLDivElement>(null);
  const navigationRef = useModalFocus(
    () => setMobileNavigationOpen(false), false,
    compactNavigation && mobileNavigationOpen,
  );

  const currentNavItem =
    navItems.find((item) => item.id === activeSection) ?? navItems[0];
  const modalOpen =
    Boolean(confirmRequest) || inviteDialogOpen || Boolean(resolveRequest);
  const serviceStatus =
    phase === "loading"
      ? {
          title: "Проверяем систему",
          detail: "Запрашиваем состояние API",
        }
      : loadError
        ? {
            title:
              loadError.status === 401 || loadError.status === 403
                ? "Сессия ограничена"
                : "Система требует внимания",
            detail:
              loadError.status === 401 || loadError.status === 403
                ? "Требуется проверка доступа"
                : "API управления недоступен",
          }
        : {
            title: "DChat на связи",
            detail:
              phase === "ready"
                ? "API управления отвечает"
                : "Ожидаем проверку состояния",
          };

  const navigationBadges = useMemo<Record<AdminSection, number | null>>(
    () => ({
      overview: null,
      users: overview?.counts.usersActive ?? null,
      chats: overview?.counts.chatsActive ?? null,
      invitations: overview?.counts.invitesPending ?? null,
      reports: overview?.counts.reportsOpen ?? null,
      flags: null,
      audit: null,
    }),
    [overview],
  );

  const showToast = useCallback((message: string, error = false) => {
    const notification = { message, error };
    setToast(notification);
    window.setTimeout(() => {
      setToast((current) => (current === notification ? null : current));
    }, error ? 7000 : 4000);
  }, []);

  const loadOverview = useCallback(
    async (shouldCommit: () => boolean = () => true): Promise<Overview> => {
      const payload = await apiRequest<{ overview: Overview }>(
        "/api/admin/overview",
      );
      if (shouldCommit()) setOverview(payload.overview);
      return payload.overview;
    },
    [],
  );

  const loadActiveSection = useCallback(
    async (append = false, cursorOverride?: string | null) => {
      const sequence = ++requestSequence.current;
      setLoadError(null);
      setPhase(append ? "ready" : "loading");

      try {
        if (activeSection === "overview") {
          await loadOverview(() => sequence === requestSequence.current);
        }

        if (activeSection === "users") {
          const payload = await apiRequest<{ users: AdminUser[]; cursor: string | null }>(
            `/api/admin/users${queryString({
              q: userQuery,
              status: userStatus,
              role: userRole,
              limit: "40",
              cursor: cursorOverride ?? undefined,
            })}`,
          );
          if (sequence !== requestSequence.current) return;
          setUsers((current) => (append ? [...current, ...payload.users] : payload.users));
          setUsersCursor(payload.cursor);
        }

        if (activeSection === "chats") {
          const payload = await apiRequest<{ chats: AdminChat[]; cursor: string | null }>(
            `/api/admin/chats${queryString({
              q: chatQuery,
              status: chatStatus,
              kind: chatKind,
              limit: "40",
              cursor: cursorOverride ?? undefined,
            })}`,
          );
          if (sequence !== requestSequence.current) return;
          setChats((current) => (append ? [...current, ...payload.chats] : payload.chats));
          setChatsCursor(payload.cursor);
        }

        if (activeSection === "invitations") {
          const payload = await apiRequest<{
            invitations: AdminInvitation[];
            cursor: string | null;
          }>(
            `/api/admin/invitations${queryString({
              q: inviteQuery,
              status: inviteStatus,
              limit: "40",
              cursor: cursorOverride ?? undefined,
            })}`,
          );
          if (sequence !== requestSequence.current) return;
          setInvitations((current) =>
            append ? [...current, ...payload.invitations] : payload.invitations,
          );
          setInvitationsCursor(payload.cursor);
        }

        if (activeSection === "reports") {
          const payload = await apiRequest<{
            reports: AdminReport[];
            cursor: string | null;
          }>(
            `/api/admin/reports${queryString({
              status: reportStatus,
              limit: "30",
              cursor: cursorOverride ?? undefined,
            })}`,
          );
          if (sequence !== requestSequence.current) return;
          setReports((current) =>
            append ? [...current, ...payload.reports] : payload.reports,
          );
          setReportsCursor(payload.cursor);
        }

        if (activeSection === "flags") {
          const payload = await apiRequest<{ flags: AdminFeatureFlag[] }>(
            "/api/admin/feature-flags",
          );
          if (sequence !== requestSequence.current) return;
          setFlags(payload.flags);
        }

        if (activeSection === "audit") {
          const payload = await apiRequest<{
            entries: AuditEntry[];
            cursor: string | null;
          }>(
            `/api/admin/audit${queryString({
              action: auditAction,
              limit: "50",
              cursor: cursorOverride ?? undefined,
            })}`,
          );
          if (sequence !== requestSequence.current) return;
          setAuditEntries((current) =>
            append ? [...current, ...payload.entries] : payload.entries,
          );
          setAuditCursor(payload.cursor);
        }

        if (sequence === requestSequence.current) setPhase("ready");
      } catch (error) {
        if (sequence !== requestSequence.current) return;
        const apiError =
          error instanceof ApiError
            ? error
            : new ApiError(0, "Сервис управления временно недоступен.", null);
        setLoadError(apiError);
        setPhase("error");
      }
    },
    [
      activeSection,
      auditAction,
      chatKind,
      chatQuery,
      chatStatus,
      inviteQuery,
      inviteStatus,
      loadOverview,
      reportStatus,
      userQuery,
      userRole,
      userStatus,
    ],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadActiveSection();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadActiveSection]);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 1020px)");
    const update = () => setCompactNavigation(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const syncSection = () => {
      const section = window.location.hash.slice(1);
      setActiveSection(navItems.find((item) => item.id === section)?.id ?? "overview");
      setMobileNavigationOpen(false);
    };
    syncSection();
    window.addEventListener("hashchange", syncSection);
    return () => window.removeEventListener("hashchange", syncSection);
  }, []);

  useEffect(() => {
    let active = true;
    void apiRequest<{
      viewer?: { id?: string; displayName?: string; email?: string; role?: UserRole } | null;
      user?: { id?: string; displayName?: string; email?: string; role?: UserRole } | null;
    }>("/api/auth/me")
      .then((payload) => {
        const sessionViewer = payload.viewer ?? payload.user;
        const displayName = sessionViewer?.displayName;
        const email = sessionViewer?.email;
        if (active && displayName && email) {
          setViewer({ id: sessionViewer?.id, displayName, email, role: sessionViewer?.role });
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [initialViewer]);

  const reloadAfterMutation = useCallback(async () => {
    await loadActiveSection();
    if (activeSection !== "overview") {
      void loadOverview().catch(() => undefined);
    }
  }, [activeSection, loadActiveSection, loadOverview]);

  const runMutation = useCallback(
    async (
      key: string,
      path: string,
      init: RequestInit,
      successMessage: string,
    ) => {
      setBusyKey(key);
      setMutationError(null);
      try {
        await apiRequest(path, init);
        await reloadAfterMutation();
        showToast(successMessage);
      } catch (error) {
        const message =
          error instanceof ApiError
            ? error.message
            : "Изменение не применено. Попробуйте ещё раз.";
        setMutationError(message);
        showToast(message, true);
        throw error;
      } finally {
        setBusyKey(null);
      }
    },
    [reloadAfterMutation, showToast],
  );

  function selectSection(section: AdminSection) {
    window.history.pushState(null, "", `#${section}`);
    setActiveSection(section);
    setMobileNavigationOpen(false);
    window.requestAnimationFrame(() => {
      contentRef.current?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    });
  }

  function askUserStatusChange(user: AdminUser) {
    setMutationError(null);
    const approving = user.status === "invited";
    const nextStatus: UserStatus =
      user.status === "disabled" || approving ? "active" : "disabled";
    setConfirmRequest({
      title: approving
        ? "Активировать аккаунт вручную?"
        : nextStatus === "disabled"
          ? "Отключить пользователя?"
          : "Вернуть доступ?",
      description:
        approving
          ? `${user.displayName} получит доступ к DChat. Решение будет записано в журнале аудита.`
          : nextStatus === "disabled"
          ? `${user.displayName} потеряет доступ к DChat. Активные сессии будут отозваны.`
          : `${user.displayName} снова сможет авторизоваться и работать в доступных чатах.`,
      confirmLabel: approving
        ? "Активировать вручную"
        : nextStatus === "disabled"
          ? "Отключить доступ"
          : "Активировать",
      tone: nextStatus === "disabled" ? "danger" : "default",
      action: () =>
        runMutation(
          `user-status-${user.id}`,
          `/api/admin/users/${encodeURIComponent(user.id)}`,
          {
            method: "PATCH",
            body: JSON.stringify({ status: nextStatus }),
          },
          approving
            ? "Аккаунт активирован"
            : nextStatus === "disabled"
              ? "Доступ отключён"
              : "Доступ восстановлен",
        ),
    });
  }

  function askUserRoleChange(user: AdminUser, role: UserRole) {
    if (role === user.role) return;
    setMutationError(null);
    setConfirmRequest({
      title: "Изменить полномочия?",
      description: `${user.displayName}: ${roleLabels[user.role]} → ${roleLabels[role]}. Изменение будет записано в журнал аудита.`,
      confirmLabel: "Изменить роль",
      tone: role === "owner" || role === "admin" ? "danger" : "default",
      action: () =>
        runMutation(
          `user-role-${user.id}`,
          `/api/admin/users/${encodeURIComponent(user.id)}`,
          {
            method: "PATCH",
            body: JSON.stringify({ role }),
          },
          "Роль пользователя обновлена",
        ),
    });
  }

  function askChatStatusChange(chat: AdminChat, status: ChatStatus) {
    if (chat.status === status) return;
    setMutationError(null);
    const destructive = status === "archived" || status === "locked";
    setConfirmRequest({
      title:
        status === "archived"
          ? "Архивировать чат?"
          : status === "locked"
            ? "Заблокировать отправку?"
            : "Восстановить чат?",
      description:
        status === "locked"
          ? `В «${chat.title}» нельзя будет отправлять новые сообщения до разблокировки.`
          : status === "archived"
            ? `«${chat.title}» исчезнет из активных списков, но история и аудит сохранятся.`
            : `«${chat.title}» снова станет активным.`,
      confirmLabel:
        status === "archived"
          ? "Архивировать"
          : status === "locked"
            ? "Заблокировать"
            : "Восстановить",
      tone: destructive ? "danger" : "default",
      action: () =>
        runMutation(
          `chat-${chat.id}`,
          `/api/admin/chats/${encodeURIComponent(chat.id)}`,
          {
            method: "PATCH",
            body: JSON.stringify({ status }),
          },
          "Статус чата обновлён",
        ),
    });
  }

  function askInvitationRevoke(invitation: AdminInvitation) {
    setMutationError(null);
    setConfirmRequest({
      title: "Отозвать приглашение?",
      description: `Ссылка для ${invitation.email} перестанет работать. Это действие нельзя отменить.`,
      confirmLabel: "Отозвать",
      tone: "danger",
      action: () =>
        runMutation(
          `invite-${invitation.id}`,
          `/api/admin/invitations/${encodeURIComponent(invitation.id)}`,
          { method: "DELETE" },
          "Приглашение отозвано",
        ),
    });
  }

  function askFlagChange(flag: AdminFeatureFlag) {
    setMutationError(null);
    const nextEnabled = !flag.enabled;
    setConfirmRequest({
      title: nextEnabled ? "Включить возможность?" : "Отключить возможность?",
      description: `Функция «${flag.name ?? flag.key}» станет ${nextEnabled ? "доступна" : "недоступна"} пользователям. Изменение применяется сразу.`,
      confirmLabel: nextEnabled ? "Включить" : "Отключить",
      tone: nextEnabled ? "default" : "danger",
      action: () =>
        runMutation(
          `flag-${flag.key}`,
          `/api/admin/feature-flags/${encodeURIComponent(flag.key)}`,
          {
            method: "PATCH",
            body: JSON.stringify({ enabled: nextEnabled }),
          },
          nextEnabled ? "Возможность включена" : "Возможность отключена",
        ),
    });
  }

  async function startReportReview(report: AdminReport) {
    try {
      await runMutation(
        `report-${report.id}`,
        `/api/admin/reports/${encodeURIComponent(report.id)}`,
        {
          method: "PATCH",
          body: JSON.stringify({ status: "reviewing" }),
        },
        "Жалоба взята в работу",
      );
    } catch {
      // runMutation already surfaced the API failure in the status toast.
    }
  }

  async function loadMore() {
    const cursor =
      activeSection === "users"
        ? usersCursor
        : activeSection === "chats"
          ? chatsCursor
          : activeSection === "invitations"
            ? invitationsCursor
            : activeSection === "reports"
              ? reportsCursor
              : activeSection === "audit"
                ? auditCursor
                : null;
    if (!cursor) return;
    setBusyKey("load-more");
    try {
      await loadActiveSection(true, cursor);
    } finally {
      setBusyKey(null);
    }
  }

  const activeCursor =
    activeSection === "users"
      ? usersCursor
      : activeSection === "chats"
        ? chatsCursor
        : activeSection === "invitations"
          ? invitationsCursor
          : activeSection === "reports"
            ? reportsCursor
            : activeSection === "audit"
              ? auditCursor
              : null;

  return (
    <main className={styles.viewport}>
      <a className={styles.skipLink} href="#admin-content" onClick={(event) => { event.preventDefault(); contentRef.current?.focus(); }}>Перейти к содержимому</a>

      <section
        className={styles.console}
        inert={modalOpen ? true : undefined}
      >
        <aside
          ref={navigationRef}
          className={`${styles.sidebar} ${mobileNavigationOpen ? styles.sidebarOpen : ""}`}
          aria-label="Навигация центра управления"
          role={compactNavigation && mobileNavigationOpen ? "dialog" : undefined}
          aria-modal={compactNavigation && mobileNavigationOpen ? true : undefined}
          tabIndex={-1}
          inert={
            compactNavigation && !mobileNavigationOpen ? true : undefined
          }
        >
          <div className={styles.brand}>
            <div className={styles.brandGlyph}>
              <span>D</span>
              <i />
            </div>
            <div>
              <strong>DChat</strong>
              <span>центр управления</span>
            </div>
            <button
              type="button"
              className={styles.mobileClose}
              onClick={() => setMobileNavigationOpen(false)}
              aria-label="Закрыть навигацию"
            >
              <X size={18} />
            </button>
          </div>

          <div className={styles.tenantSignal}>
            <span className={styles.livePulse} />
            <div>
              <strong>{serviceStatus.title}</strong>
              <small>{serviceStatus.detail}</small>
            </div>
            <RadioTower size={16} />
          </div>

          <nav className={styles.navigation}>
            <span className={styles.navLabel}>Управление</span>
            {navItems.map((item) => {
              const Icon = item.icon;
              const badge = navigationBadges[item.id];
              return (
                <button
                  type="button"
                  key={item.id}
                  className={activeSection === item.id ? styles.navActive : ""}
                  onClick={() => selectSection(item.id)}
                  aria-current={activeSection === item.id ? "page" : undefined}
                >
                  <span className={styles.navIcon}>
                    <Icon size={17} />
                  </span>
                  <span className={styles.navCopy}>
                    <strong>{item.label}</strong>
                    <small>{item.caption}</small>
                  </span>
                  {typeof badge === "number" && badge > 0 ? <b>{badge}</b> : null}
                  <ChevronRight className={styles.navChevron} size={14} />
                </button>
              );
            })}
          </nav>

          <div className={styles.sidebarFoot}>
            <div className={styles.securitySeal}>
              <Fingerprint size={22} />
              <span>
                <strong>Доступ по ролям</strong>
                <small>Все изменения сохраняются</small>
              </span>
              <ShieldCheck size={16} />
            </div>
            <Link className={styles.backLink} href="/">
              <ArrowLeft size={15} />
              Вернуться в DChat
            </Link>
          </div>
        </aside>

        {mobileNavigationOpen ? (
          <button
            type="button"
            className={styles.mobileScrim}
            onClick={() => setMobileNavigationOpen(false)}
            aria-label="Закрыть навигацию"
          />
        ) : null}

        <div className={styles.workspace} inert={compactNavigation && mobileNavigationOpen ? true : undefined}>
          <header className={styles.topbar}>
            <button
              type="button"
              className={styles.menuButton}
              onClick={() => setMobileNavigationOpen(true)}
              aria-label="Открыть навигацию"
              aria-expanded={mobileNavigationOpen}
            >
              <Menu size={19} />
            </button>
            <div className={styles.breadcrumb}>
              <span>DChat</span>
              <ChevronRight size={13} />
              <strong>{currentNavItem.label}</strong>
            </div>
            <div className={styles.topbarActions}>
              <button
                type="button"
                className={styles.iconButton}
                onClick={() => void loadActiveSection()}
                aria-label="Обновить данные"
                disabled={phase === "loading"}
              >
                <RefreshCw size={17} className={phase === "loading" ? styles.spin : ""} />
              </button>
              <span className={styles.secureChip}>
                <LockKeyhole size={13} />
                Активная сессия
              </span>
              <div className={styles.viewer}>
                <span>{initials(viewer?.displayName ?? "D Chat")}</span>
                <div>
                  <strong>{viewer?.displayName ?? "Администратор"}</strong>
                  <small>{viewer?.email ?? "Проверка сессии…"}</small>
                </div>
              </div>
            </div>
          </header>

          <div className={styles.content} id="admin-content" ref={contentRef} tabIndex={-1} aria-busy={phase === "loading"}>
            {loadError?.status === 401 || loadError?.status === 403 ? (
              <AccessState error={loadError} />
            ) : (
              <>
                {activeSection === "overview" ? (
                  <OverviewSection
                    overview={overview}
                    phase={phase}
                    error={loadError}
                    onRetry={() => void loadActiveSection()}
                    onNavigate={selectSection}
                  />
                ) : null}

                {activeSection === "users" ? (
                  <UsersSection
                    users={users}
                    phase={phase}
                    error={loadError}
                    searchDraft={userSearchDraft}
                    status={userStatus}
                    role={userRole}
                    viewerRole={viewer?.role}
                    viewerId={viewer?.id}
                    busyKey={busyKey}
                    onSearchDraft={setUserSearchDraft}
                    onSearch={() => setUserQuery(userSearchDraft.trim())}
                    onStatus={setUserStatus}
                    onRole={setUserRole}
                    onStatusChange={askUserStatusChange}
                    onRoleChange={askUserRoleChange}
                    onRetry={() => void loadActiveSection()}
                  />
                ) : null}

                {activeSection === "chats" ? (
                  <ChatsSection
                    chats={chats}
                    phase={phase}
                    error={loadError}
                    searchDraft={chatSearchDraft}
                    status={chatStatus}
                    kind={chatKind}
                    busyKey={busyKey}
                    onSearchDraft={setChatSearchDraft}
                    onSearch={() => setChatQuery(chatSearchDraft.trim())}
                    onStatus={setChatStatus}
                    onKind={setChatKind}
                    onStatusChange={askChatStatusChange}
                    onRetry={() => void loadActiveSection()}
                  />
                ) : null}

                {activeSection === "invitations" ? (
                  <InvitationsSection
                    invitations={invitations}
                    phase={phase}
                    error={loadError}
                    searchDraft={inviteSearchDraft}
                    status={inviteStatus}
                    busyKey={busyKey}
                    onSearchDraft={setInviteSearchDraft}
                    onSearch={() => setInviteQuery(inviteSearchDraft.trim())}
                    onStatus={setInviteStatus}
                    onCreate={() => {
                      setMutationError(null);
                      setInviteResult(null);
                      setInviteDialogOpen(true);
                    }}
                    onRevoke={askInvitationRevoke}
                    onRetry={() => void loadActiveSection()}
                  />
                ) : null}

                {activeSection === "reports" ? (
                  <ReportsSection
                    reports={reports}
                    phase={phase}
                    error={loadError}
                    status={reportStatus}
                    busyKey={busyKey}
                    onStatus={setReportStatus}
                    onReview={(report) => void startReportReview(report)}
                    onResolve={(report, status) => { setMutationError(null); setResolveRequest({ report, status }); }}
                    onRetry={() => void loadActiveSection()}
                  />
                ) : null}

                {activeSection === "flags" ? (
                  <FlagsSection
                    flags={flags}
                    phase={phase}
                    error={loadError}
                    busyKey={busyKey}
                    onToggle={askFlagChange}
                    onRetry={() => void loadActiveSection()}
                  />
                ) : null}

                {activeSection === "audit" ? (
                  <AuditSection
                    entries={auditEntries}
                    phase={phase}
                    error={loadError}
                    actionDraft={auditActionDraft}
                    onActionDraft={setAuditActionDraft}
                    onSearch={() => setAuditAction(auditActionDraft.trim())}
                    onRetry={() => void loadActiveSection()}
                  />
                ) : null}

                {activeCursor && phase !== "loading" && !loadError ? (
                  <button
                    type="button"
                    className={styles.loadMore}
                    onClick={() => void loadMore()}
                    disabled={busyKey === "load-more"}
                  >
                    {busyKey === "load-more" ? (
                      <LoaderCircle className={styles.spin} size={16} />
                    ) : (
                      <Plus size={16} />
                    )}
                    Загрузить ещё
                  </button>
                ) : null}
              </>
            )}
          </div>
        </div>
      </section>

      {confirmRequest ? (
        <ConfirmDialog
          request={confirmRequest}
          error={mutationError}
          busy={Boolean(busyKey)}
          onCancel={() => setConfirmRequest(null)}
          onConfirm={async () => {
            try {
              await confirmRequest.action();
              setConfirmRequest(null);
            } catch {
              // Mutation feedback is already shown by runMutation.
            }
          }}
        />
      ) : null}

      {inviteDialogOpen ? (
        <InviteDialog
          error={mutationError}
          result={inviteResult}
          busy={busyKey === "create-invite"}
          viewerRole={viewer?.role}
          onClose={() => {
            if (busyKey === "create-invite") return;
            setInviteDialogOpen(false);
            setInviteResult(null);
          }}
          onCopy={(value) => {
            void navigator.clipboard
              .writeText(value)
              .then(() => showToast("Ссылка скопирована"))
              .catch(() => showToast("Не удалось скопировать ссылку", true));
          }}
          onSubmit={async (values) => {
            setBusyKey("create-invite");
            setMutationError(null);
            try {
              const payload = await apiRequest<{
                inviteUrl?: string;
                invitation: AdminInvitation;
              }>("/api/admin/invitations", {
                method: "POST",
                body: JSON.stringify(values),
              });
              const inviteUrl = payload.inviteUrl ?? payload.invitation.inviteUrl;
              if (!inviteUrl) {
                throw new ApiError(
                  502,
                  "Сервер создал приглашение без ссылки. Отзовите его и повторите попытку.",
                  null,
                );
              }
              setInviteResult({
                invitation: payload.invitation,
                inviteUrl,
              });
              await reloadAfterMutation();
              showToast("Приглашение создано");
            } catch (error) {
              const message = error instanceof ApiError ? error.message : "Не удалось создать приглашение";
              setMutationError(message);
              showToast(message, true);
            } finally {
              setBusyKey(null);
            }
          }}
        />
      ) : null}

      {resolveRequest ? (
        <ResolveDialog
          error={mutationError}
          request={resolveRequest}
          busy={busyKey === `report-${resolveRequest.report.id}`}
          onClose={() => setResolveRequest(null)}
          onSubmit={async (resolution) => {
            try {
              await runMutation(
                `report-${resolveRequest.report.id}`,
                `/api/admin/reports/${encodeURIComponent(resolveRequest.report.id)}`,
                {
                  method: "PATCH",
                  body: JSON.stringify({
                    status: resolveRequest.status,
                    resolution,
                  }),
                },
                resolveRequest.status === "resolved"
                  ? "Жалоба решена"
                  : "Жалоба отклонена",
              );
              setResolveRequest(null);
            } catch {
              // Mutation feedback is already shown by runMutation.
            }
          }}
        />
      ) : null}

      {toast ? (
        <div className={`${styles.toast} ${toast.error ? styles.toastError : ""}`} role={toast.error ? "alert" : "status"}>
          {toast.error ? <CircleAlert size={18} /> : <CheckCircle2 size={18} />}
          <span>{toast.message}</span>
          <button type="button" onClick={() => setToast(null)} aria-label="Закрыть уведомление"><X size={16} /></button>
        </div>
      ) : null}
    </main>
  );
}

function SectionHeading({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow: string;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className={styles.sectionHeading}>
      <div>
        <span>{eyebrow}</span>
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {action}
    </div>
  );
}

function OverviewSection({
  overview,
  phase,
  error,
  onRetry,
  onNavigate,
}: {
  overview: Overview | null;
  phase: LoadPhase;
  error: ApiError | null;
  onRetry: () => void;
  onNavigate: (section: AdminSection) => void;
}) {
  if (phase === "loading" && !overview) return <LoadingState variant="overview" />;
  if (error && !overview) return <ErrorState error={error} onRetry={onRetry} />;
  if (!overview) return <EmptyState title="Нет данных обзора" />;

  const metrics = [
    {
      label: "Активные пользователи",
      value: overview.counts.usersActive,
      note: `${formatNumber(overview.counts.usersDisabled)} отключено`,
      icon: Users,
      tone: "violet",
      section: "users" as AdminSection,
    },
    {
      label: "Активные чаты",
      value: overview.counts.chatsActive,
      note: "Все типы чатов",
      icon: Network,
      tone: "mint",
      section: "chats" as AdminSection,
    },
    {
      label: "Сообщений за 24 часа",
      value: overview.counts.messages24h,
      note: "В DChat за последние сутки",
      icon: Activity,
      tone: "blue",
      section: "audit" as AdminSection,
    },
    {
      label: "Активные жалобы",
      value: overview.counts.reportsOpen,
      note: `${formatNumber(overview.counts.invitesPending)} приглашений ожидают`,
      icon: BellRing,
      tone: overview.counts.reportsOpen > 0 ? "rose" : "amber",
      section: "reports" as AdminSection,
    },
  ];

  return (
    <>
      <SectionHeading
        eyebrow="Центр управления DChat"
        title="Всё под контролем"
        description="Люди, общение и безопасность — главное о вашем DChat."
        action={
          <div className={styles.liveStatus}>
            <span />
            {phase === "loading" ? "Обновляем данные…" : error ? "Данные не обновлены" : "Данные загружены"}
          </div>
        }
      />

      {error ? <ErrorState error={error} onRetry={onRetry} /> : null}

      <div className={styles.metricGrid}>
        {metrics.map((metric) => {
          const Icon = metric.icon;
          return (
            <button
              type="button"
              key={metric.label}
              className={`${styles.metricCard} ${metric.tone === "rose" ? styles.tonerose : ""}`}
              onClick={() => onNavigate(metric.section)}
            >
              <span className={styles.metricIcon}>
                <Icon size={19} />
              </span>
              <span className={styles.metricValue}>{formatNumber(metric.value)}</span>
              <strong>{metric.label}</strong>
              <small>{metric.note}</small>
              <ChevronRight size={15} />
            </button>
          );
        })}
      </div>

      <div className={styles.overviewSplit}>
        <section className={styles.commandPanel}>
          <header className={styles.panelHeader}>
            <div>
              <span>Функции продукта</span>
              <h2>Управление возможностями</h2>
            </div>
            <button type="button" onClick={() => onNavigate("flags")}>
              Все настройки <ChevronRight size={14} />
            </button>
          </header>
          <div className={styles.flagPreviewList}>
            {overview.featureFlags.slice(0, 5).map((flag) => (
              <div key={flag.key} className={styles.flagPreview}>
                <span className={flag.enabled ? styles.signalOn : styles.signalOff}>
                  {flag.enabled ? <Sparkles size={14} /> : <Ban size={14} />}
                </span>
                <span>
                  <strong>{flag.name ?? flag.key}</strong>
                  <small>{flag.description ?? flag.key}</small>
                </span>
                <b>{flag.enabled ? "Вкл" : "Выкл"}</b>
              </div>
            ))}
            {!overview.featureFlags.length ? (
              <EmptyInline text="Функции пока не настроены" />
            ) : null}
          </div>
        </section>

        <section className={styles.commandPanel}>
          <header className={styles.panelHeader}>
            <div>
              <span>Журнал событий</span>
              <h2>Последние события</h2>
            </div>
            <button type="button" onClick={() => onNavigate("audit")}>
              Открыть журнал <ChevronRight size={14} />
            </button>
          </header>
          <div className={styles.auditPreviewList}>
            {overview.recentAudit.slice(0, 6).map((entry) => (
              <div className={styles.auditPreview} key={entry.id}>
                <span>
                  <CircleDot size={12} />
                </span>
                <div>
                  <strong>{humanizeAction(entry.action)}</strong>
                  <small>
                    {entry.actorName ?? entry.actorEmail ?? "Система"} ·{" "}
                    {formatRelative(entry.occurredAt)}
                  </small>
                </div>
              </div>
            ))}
            {!overview.recentAudit.length ? (
              <EmptyInline text="Событий аудита пока нет" />
            ) : null}
          </div>
        </section>
      </div>

      <section className={styles.trustStrip}>
        <div>
          <ShieldCheck size={19} />
          <span>
            <strong>Доступ по ролям</strong>
            <small>Проверяется на сервере</small>
          </span>
        </div>
        <i />
        <div>
          <Fingerprint size={19} />
          <span>
            <strong>Журнал действий</strong>
            <small>Каждое изменение сохранено</small>
          </span>
        </div>
        <i />
        <div>
          <LockKeyhole size={19} />
          <span>
            <strong>Разделение данных</strong>
            <small>Только ваше рабочее пространство</small>
          </span>
        </div>
      </section>
    </>
  );
}

function UsersSection(props: {
  users: AdminUser[];
  phase: LoadPhase;
  error: ApiError | null;
  searchDraft: string;
  status: string;
  role: string;
  viewerRole?: UserRole;
  viewerId?: string;
  busyKey: string | null;
  onSearchDraft: (value: string) => void;
  onSearch: () => void;
  onStatus: (value: string) => void;
  onRole: (value: string) => void;
  onStatusChange: (user: AdminUser) => void;
  onRoleChange: (user: AdminUser, role: UserRole) => void;
  onRetry: () => void;
}) {
  return (
    <>
      <SectionHeading
        eyebrow="Пользователи DChat"
        title="Пользователи"
        description="Люди в DChat: роли, активность и доступ к аккаунтам."
      />
      <FilterBar
        search={props.searchDraft}
        placeholder="Имя или email"
        onSearchChange={props.onSearchDraft}
        onSubmit={props.onSearch}
      >
        <FilterSelect
          label="Статус"
          value={props.status}
          onChange={props.onStatus}
          options={[
            ["", "Все статусы"],
            ["active", "Активные"],
            ["disabled", "Отключённые"],
            ["invited", "Приглашённые"],
          ]}
        />
        <FilterSelect
          label="Роль"
          value={props.role}
          onChange={props.onRole}
          options={[
            ["", "Все роли"],
            ...roleOptions.map((role) => [role, roleLabels[role]] as [string, string]),
          ]}
        />
      </FilterBar>

      {props.phase === "loading" ? <LoadingState /> : null}
      {props.error ? <ErrorState error={props.error} onRetry={props.onRetry} /> : null}
      {props.phase === "ready" && !props.error ? (
        <div className={styles.dataPanel} role="list" aria-label="Пользователи">
          <div className={`${styles.dataRow} ${styles.userHeader}`} aria-hidden="true">
            <span>Пользователь</span>
            <span>Аккаунт</span>
            <span>Роль</span>
            <span>Активность</span>
            <span>Доступ</span>
          </div>
          {props.users.map((user) => (
            <div className={`${styles.dataRow} ${styles.userRow}`} role="listitem" aria-label={user.displayName} key={user.id}>
              <div className={styles.identityCell}>
                <span className={styles.avatar}>{initials(user.displayName)}</span>
                <span>
                  <strong>{user.displayName}{user.id === props.viewerId ? <em className={styles.youBadge}>Вы</em> : null}</strong>
                  <small>{user.email}</small>
                </span>
              </div>
              <div data-label="Аккаунт">
                <StatusPill
                  label={user.accountType === "internal" ? "DChat" : "Внешний"}
                  tone={user.accountType === "internal" ? "mint" : "amber"}
                />
              </div>
              <label className={styles.inlineSelect}>
                <span className={styles.srOnly}>Роль {user.displayName}</span>
                <select
                  value={user.role}
                  onChange={(event) =>
                    props.onRoleChange(user, event.target.value as UserRole)
                  }
                  disabled={Boolean(props.busyKey) || props.viewerRole !== "owner" || user.id === props.viewerId}
                  title={
                    user.id === props.viewerId ? "Нельзя изменить собственную роль" : props.viewerRole === "owner"
                      ? "Изменить роль"
                      : "Роли может менять только владелец"
                  }
                >
                  {roleOptions.map((role) => (
                    <option value={role} key={role}>
                      {roleLabels[role]}
                    </option>
                  ))}
                </select>
              </label>
              <div className={styles.activityCell}>
                <span className={user.status === "active" ? styles.online : styles.offline} />
                <span>
                  <strong>{userStatusLabels[user.status]}</strong>
                  <small>{formatRelative(user.lastSeenAt)}</small>
                </span>
              </div>
              <button
                type="button"
                className={
                  user.status === "disabled" || user.status === "invited"
                    ? styles.actionRestore
                    : styles.actionDanger
                }
                onClick={() => props.onStatusChange(user)}
                disabled={
                  Boolean(props.busyKey) ||
                  user.id === props.viewerId ||
                  (props.viewerRole !== "owner" &&
                    (user.role === "owner" || user.role === "admin"))
                }
              >
                {props.busyKey === `user-status-${user.id}` ? (
                  <LoaderCircle className={styles.spin} size={14} />
                ) : user.status === "disabled" || user.status === "invited" ? (
                  <BadgeCheck size={14} />
                ) : (
                  <Ban size={14} />
                )}
                {user.status === "invited"
                  ? "Активировать"
                  : user.status === "disabled"
                    ? "Активировать"
                    : "Отключить"}
              </button>
            </div>
          ))}
          {!props.users.length ? <EmptyState title="Пользователи не найдены" compact /> : null}
        </div>
      ) : null}
    </>
  );
}

function ChatsSection(props: {
  chats: AdminChat[];
  phase: LoadPhase;
  error: ApiError | null;
  searchDraft: string;
  status: string;
  kind: string;
  busyKey: string | null;
  onSearchDraft: (value: string) => void;
  onSearch: () => void;
  onStatus: (value: string) => void;
  onKind: (value: string) => void;
  onStatusChange: (chat: AdminChat, status: ChatStatus) => void;
  onRetry: () => void;
}) {
  return (
    <>
      <SectionHeading
        eyebrow="Общение"
        title="Чаты"
        description="Управляйте личными диалогами, группами и каналами."
      />
      <FilterBar
        search={props.searchDraft}
        placeholder="Название чата"
        onSearchChange={props.onSearchDraft}
        onSubmit={props.onSearch}
      >
        <FilterSelect
          label="Тип"
          value={props.kind}
          onChange={props.onKind}
          options={[
            ["", "Все типы"],
            ["direct", "Диалоги"],
            ["group", "Группы"],
            ["channel", "Каналы"],
          ]}
        />
        <FilterSelect
          label="Статус"
          value={props.status}
          onChange={props.onStatus}
          options={[
            ["", "Все статусы"],
            ["active", "Активные"],
            ["locked", "Заблокированные"],
            ["archived", "Архивные"],
          ]}
        />
      </FilterBar>

      {props.phase === "loading" ? <LoadingState /> : null}
      {props.error ? <ErrorState error={props.error} onRetry={props.onRetry} /> : null}
      {props.phase === "ready" && !props.error ? (
        <div className={styles.cardGrid}>
          {props.chats.map((chat) => (
            <article className={styles.chatCard} key={chat.id}>
              <header>
                <span className={styles.chatGlyph}>
                  {chat.kind === "channel" ? (
                    <RadioTower size={18} />
                  ) : (
                    <MessageSquareMore size={18} />
                  )}
                </span>
                <div>
                  <strong>{chat.title}</strong>
                  <small>
                    {chat.roomType === "meeting"
                      ? "Группа"
                      : chatKindLabels[chat.kind]}
                  </small>
                </div>
                <StatusPill
                  label={chatStatusLabels[chat.status]}
                  tone={
                    chat.status === "active"
                      ? "mint"
                      : chat.status === "locked"
                        ? "rose"
                        : "slate"
                  }
                />
              </header>
              <div className={styles.chatStats}>
                <span>
                  <Users size={14} />
                  <strong>{formatNumber(chat.memberCount)}</strong>
                  участников
                </span>
                <span>
                  <MessageSquareMore size={14} />
                  <strong>{formatNumber(chat.messageCount)}</strong>
                  сообщений
                </span>
              </div>
              <div className={styles.chatSecurity}>
                <Shield size={14} />
                {securityLabels[chat.securityLevel]}
                <span>·</span>
                {formatRelative(chat.lastMessageAt)}
              </div>
              <footer>
                {chat.status !== "active" ? (
                  <button
                    type="button"
                    onClick={() => props.onStatusChange(chat, "active")}
                    disabled={Boolean(props.busyKey)}
                  >
                    <Check size={14} /> Восстановить
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => props.onStatusChange(chat, "locked")}
                    disabled={Boolean(props.busyKey)}
                  >
                    <LockKeyhole size={14} /> Только чтение
                  </button>
                )}
                {chat.status !== "archived" ? (
                  <button
                    type="button"
                    className={styles.dangerText}
                    onClick={() => props.onStatusChange(chat, "archived")}
                    disabled={Boolean(props.busyKey)}
                  >
                    {props.busyKey === `chat-${chat.id}` ? (
                      <LoaderCircle className={styles.spin} size={14} />
                    ) : (
                      <Archive size={14} />
                    )}
                    В архив
                  </button>
                ) : null}
              </footer>
            </article>
          ))}
          {!props.chats.length ? <EmptyState title="Чаты не найдены" description="Попробуйте другое название или измените фильтры." compact /> : null}
        </div>
      ) : null}
    </>
  );
}

function InvitationsSection(props: {
  invitations: AdminInvitation[];
  phase: LoadPhase;
  error: ApiError | null;
  searchDraft: string;
  status: string;
  busyKey: string | null;
  onSearchDraft: (value: string) => void;
  onSearch: () => void;
  onStatus: (value: string) => void;
  onCreate: () => void;
  onRevoke: (invitation: AdminInvitation) => void;
  onRetry: () => void;
}) {
  return (
    <>
      <SectionHeading
        eyebrow="Новые участники"
        title="Приглашения"
        description="Одноразовые ссылки с ограниченным сроком действия и заранее назначенной ролью."
        action={
          <button type="button" className={styles.primaryButton} onClick={props.onCreate}>
            <UserPlus size={16} />
            Новое приглашение
          </button>
        }
      />
      <FilterBar
        search={props.searchDraft}
        placeholder="Почта приглашённого"
        onSearchChange={props.onSearchDraft}
        onSubmit={props.onSearch}
      >
        <FilterSelect
          label="Статус"
          value={props.status}
          onChange={props.onStatus}
          options={[
            ["", "Все статусы"],
            ["pending", "Ожидают"],
            ["accepted", "Приняты"],
            ["revoked", "Отозваны"],
            ["expired", "Истекли"],
          ]}
        />
      </FilterBar>

      {props.phase === "loading" ? <LoadingState /> : null}
      {props.error ? <ErrorState error={props.error} onRetry={props.onRetry} /> : null}
      {props.phase === "ready" && !props.error ? (
        <div className={styles.dataPanel} role="list" aria-label="Приглашения">
          <div className={`${styles.dataRow} ${styles.inviteHeader}`} aria-hidden="true">
            <span>Получатель</span>
            <span>Доступ</span>
            <span>Статус</span>
            <span>Срок действия</span>
            <span />
          </div>
          {props.invitations.map((invitation) => (
            <div
              className={`${styles.dataRow} ${styles.inviteRow}`}
              role="listitem"
              aria-label={invitation.email}
              key={invitation.id}
            >
              <div className={styles.identityCell}>
                <span className={`${styles.avatar} ${styles.inviteAvatar}`}>
                  <KeyRound size={16} />
                </span>
                <span>
                  <strong>{invitation.displayName || invitation.email}</strong>
                  <small>{invitation.email}</small>
                </span>
              </div>
              <div className={styles.stackCell}>
                <strong>{roleLabels[invitationRole(invitation)]}</strong>
                <small>
                  {invitation.accountType === "internal" ? "Аккаунт DChat" : "Внешний аккаунт"}
                </small>
              </div>
              <StatusPill
                label={
                  invitation.status === "pending"
                    ? "Ожидает"
                    : invitation.status === "accepted"
                      ? "Принято"
                      : invitation.status === "revoked"
                        ? "Отозвано"
                        : "Истекло"
                }
                tone={
                  invitation.status === "pending"
                    ? "amber"
                    : invitation.status === "accepted"
                      ? "mint"
                      : "slate"
                }
              />
              <div className={styles.stackCell}>
                <strong>{formatDate(invitation.expiresAt)}</strong>
                <small>Создано {formatDate(invitation.createdAt, false)}</small>
              </div>
              {invitation.status === "pending" ? (
                <button
                  type="button"
                  className={styles.iconDanger}
                  onClick={() => props.onRevoke(invitation)}
                  disabled={Boolean(props.busyKey)}
                  aria-label={`Отозвать приглашение ${invitation.email}`}
                >
                  {props.busyKey === `invite-${invitation.id}` ? (
                    <LoaderCircle className={styles.spin} size={15} />
                  ) : (
                    <Trash2 size={15} />
                  )}
                </button>
              ) : (
                <span />
              )}
            </div>
          ))}
          {!props.invitations.length ? (
            <EmptyState title="Приглашения не найдены" compact />
          ) : null}
        </div>
      ) : null}
    </>
  );
}

export function ReportsSection(props: {
  reports: AdminReport[];
  phase: LoadPhase;
  error: ApiError | null;
  status: string;
  busyKey: string | null;
  onStatus: (value: string) => void;
  onReview: (report: AdminReport) => void;
  onResolve: (report: AdminReport, status: "resolved" | "dismissed") => void;
  onRetry: () => void;
}) {
  const tabs: Array<[string, string]> = [
    ["", "Все"],
    ["open", "Новые"],
    ["reviewing", "На проверке"],
    ["resolved", "Решённые"],
    ["dismissed", "Отклонённые"],
  ];

  return (
    <>
      <SectionHeading
        eyebrow="Безопасность общения"
        title="Модерация"
        description="Разбирайте жалобы с контекстом сообщения и фиксируйте итоговое решение."
      />
      <div className={styles.segmented} role="group" aria-label="Статус жалоб">
        {tabs.map(([value, label]) => (
          <button
            type="button"
            aria-pressed={props.status === value}
            className={props.status === value ? styles.segmentActive : ""}
            onClick={() => props.onStatus(value)}
            key={value || "all"}
          >
            {label}
          </button>
        ))}
      </div>

      {props.phase === "loading" ? <LoadingState /> : null}
      {props.error ? <ErrorState error={props.error} onRetry={props.onRetry} /> : null}
      {props.phase === "ready" && !props.error ? (
        <div className={styles.reportList}>
          {props.reports.map((report) => (
            <article className={styles.reportCard} key={report.id}>
              <header>
                <span className={styles.reportIcon}>
                  <Flag size={17} />
                </span>
                <div>
                  <strong>{reportReasonLabels[report.reason] ?? report.reason}</strong>
                  <small>
                    {report.reporter.displayName ??
                      report.reporter.email ??
                      "Пользователь"}{" "}
                    · {formatDate(report.createdAt)}
                  </small>
                </div>
                <StatusPill
                  label={reportStatusLabels[report.status]}
                  tone={
                    report.status === "open"
                      ? "rose"
                      : report.status === "reviewing"
                        ? "amber"
                        : report.status === "resolved"
                          ? "mint"
                          : "slate"
                  }
                />
              </header>
              <blockquote>
                <MessageSquareMore size={15} />
                <p>{report.message.body || "Сообщение недоступно"}</p>
              </blockquote>
              {report.details ? <p className={styles.reportDetails}>{report.details}</p> : null}
              {report.resolution ? (
                <div className={styles.resolutionNote}>
                  <CheckCircle2 size={15} />
                  <span>
                    <strong>Решение</strong>
                    {report.resolution}
                  </span>
                </div>
              ) : null}
              {report.status === "open" || report.status === "reviewing" ? (
                <footer>
                  {report.status === "open" ? (
                    <button
                      type="button"
                      onClick={() => props.onReview(report)}
                      disabled={Boolean(props.busyKey)}
                    >
                      <Eye size={14} />
                      Взять в работу
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={styles.primarySmall}
                    onClick={() => props.onResolve(report, "resolved")}
                    disabled={Boolean(props.busyKey)}
                  >
                    {props.busyKey === `report-${report.id}` ? (
                      <LoaderCircle className={styles.spin} size={14} />
                    ) : (
                      <CheckCircle2 size={14} />
                    )}
                    Решить
                  </button>
                  <button
                    type="button"
                    className={styles.textButton}
                    onClick={() => props.onResolve(report, "dismissed")}
                    disabled={Boolean(props.busyKey)}
                  >
                    Отклонить
                  </button>
                </footer>
              ) : null}
            </article>
          ))}
          {!props.reports.length ? (
            <EmptyState
              title="Очередь пуста"
              description="Жалоб с выбранным статусом нет."
              compact
            />
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function FlagsSection(props: {
  flags: AdminFeatureFlag[];
  phase: LoadPhase;
  error: ApiError | null;
  busyKey: string | null;
  onToggle: (flag: AdminFeatureFlag) => void;
  onRetry: () => void;
}) {
  return (
    <>
      <SectionHeading
        eyebrow="Настройки DChat"
        title="Возможности продукта"
        description="Включайте модули поэтапно, не меняя конфигурацию и не перезапуская сервис."
      />
      <div className={styles.policyNotice}>
        <CircleAlert size={17} />
        <span>
          <strong>Изменения применяются сразу</strong>
          Перед отключением убедитесь, что активные процессы пользователей завершены.
        </span>
      </div>
      {props.phase === "loading" ? <LoadingState /> : null}
      {props.error ? <ErrorState error={props.error} onRetry={props.onRetry} /> : null}
      {props.phase === "ready" && !props.error ? (
        <div className={styles.flagGrid}>
          {props.flags.map((flag) => (
            <article className={flag.enabled ? styles.flagCardOn : styles.flagCard} key={flag.key}>
              <header>
                <span>
                  {flag.enabled ? <Sparkles size={18} /> : <Settings2 size={18} />}
                </span>
                <StatusPill
                  label={flag.enabled ? "Включено" : "Отключено"}
                  tone={flag.enabled ? "mint" : "slate"}
                />
              </header>
              <h2>{flag.name ?? flag.key}</h2>
              <p>{flag.description ?? "Управляемая возможность DChat."}</p>
              <code>{flag.key}</code>
              <footer>
                <span>
                  <small>Область</small>
                  <strong>{!flag.scope || flag.scope === "tenant" ? "Ваш DChat" : flag.scope}</strong>
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={flag.enabled}
                  aria-label={`${flag.enabled ? "Отключить" : "Включить"} ${flag.name ?? flag.key}`}
                  onClick={() => props.onToggle(flag)}
                  disabled={Boolean(props.busyKey)}
                  className={flag.enabled ? styles.switchOn : styles.switch}
                >
                  {props.busyKey === `flag-${flag.key}` ? (
                    <LoaderCircle className={styles.spin} size={18} />
                  ) : flag.enabled ? (
                    <ToggleRight size={31} />
                  ) : (
                    <ToggleLeft size={31} />
                  )}
                </button>
              </footer>
            </article>
          ))}
          {!props.flags.length ? (
            <EmptyState title="Возможности пока не настроены" compact />
          ) : null}
        </div>
      ) : null}
    </>
  );
}

export function AuditSection(props: {
  entries: AuditEntry[];
  phase: LoadPhase;
  error: ApiError | null;
  actionDraft: string;
  onActionDraft: (value: string) => void;
  onSearch: () => void;
  onRetry: () => void;
}) {
  return (
    <>
      <SectionHeading
        eyebrow="История действий"
        title="Журнал аудита"
        description="Хронология административных действий и событий безопасности без возможности изменения."
        action={
          <span className={styles.auditSeal}>
            <ShieldCheck size={15} /> Только чтение
          </span>
        }
      />
      <FilterBar
        search={props.actionDraft}
        placeholder="Действие, например admin.user.update"
        onSearchChange={props.onActionDraft}
        onSubmit={props.onSearch}
      />
      {props.phase === "loading" ? <LoadingState /> : null}
      {props.error ? <ErrorState error={props.error} onRetry={props.onRetry} /> : null}
      {props.phase === "ready" && !props.error ? (
        <div className={styles.auditTimeline}>
          {props.entries.map((entry, index) => (
            <article key={entry.id}>
              <div className={styles.timelineRail}>
                <span />
                {index < props.entries.length - 1 ? <i /> : null}
              </div>
              <div className={styles.auditEvent}>
                <header>
                  <span className={styles.auditAction}>{humanizeAction(entry.action)}</span>
                  <time>{formatDate(entry.occurredAt)}</time>
                </header>
                <p>
                  <strong>{entry.actorName ?? entry.actorEmail ?? "Система"}</strong>
                  <span>· объект</span>
                  <code>{entry.entityType}</code>
                  <small>{entry.entityId}</small>
                </p>
                <details>
                  <summary>
                    <TerminalSquare size={13} /> Технические детали
                  </summary>
                  <pre>
                    {typeof entry.metadataJson === "string"
                      ? entry.metadataJson
                      : JSON.stringify(entry.metadata ?? {}, null, 2)}
                  </pre>
                </details>
              </div>
            </article>
          ))}
          {!props.entries.length ? <EmptyState title="События не найдены" compact /> : null}
        </div>
      ) : null}
    </>
  );
}

function FilterBar({
  search,
  placeholder,
  onSearchChange,
  onSubmit,
  children,
}: {
  search: string;
  placeholder: string;
  onSearchChange: (value: string) => void;
  onSubmit: () => void;
  children?: React.ReactNode;
}) {
  return (
    <div className={styles.filterBar}>
      <form
        className={styles.adminSearch}
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <Search size={16} />
        <input
          value={search}
          onChange={(event) => onSearchChange(event.target.value)}
          placeholder={placeholder}
          aria-label={placeholder}
        />
        <button type="submit">Найти</button>
      </form>
      <div className={styles.filterControls}>{children}</div>
    </div>
  );
}

function FilterSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: Array<[string, string]>;
  onChange: (value: string) => void;
}) {
  return (
    <label className={styles.filterSelect}>
      <span>{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map(([optionValue, optionLabel]) => (
          <option value={optionValue} key={optionValue || "all"}>
            {optionLabel}
          </option>
        ))}
      </select>
    </label>
  );
}

function StatusPill({
  label,
  tone,
}: {
  label: string;
  tone: "mint" | "amber" | "rose" | "slate";
}) {
  return <span className={`${styles.statusPill} ${styles[`pill${tone}`]}`}>{label}</span>;
}

function LoadingState({ variant = "list" }: { variant?: "list" | "overview" }) {
  return (
    <div className={variant === "overview" ? styles.overviewSkeleton : styles.listSkeleton} role="status" aria-label="Загрузка данных">
      {Array.from({ length: variant === "overview" ? 6 : 7 }).map((_, index) => (
        <span key={index} aria-hidden="true" />
      ))}
    </div>
  );
}

function ErrorState({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  return (
    <div className={styles.errorState} role="alert">
      <CircleAlert size={25} />
      <div>
        <strong>Данные не загрузились</strong>
        <p>{error.message}</p>
        {error.requestId ? <code>Request ID: {error.requestId}</code> : null}
      </div>
      <button type="button" onClick={onRetry}>
        <RefreshCw size={14} /> Повторить
      </button>
    </div>
  );
}

function AccessState({ error }: { error: ApiError }) {
  const unauthenticated = error.status === 401;
  return (
    <div className={styles.accessState}>
      <div className={styles.accessHalo}>
        {unauthenticated ? <KeyRound size={34} /> : <ShieldAlert size={34} />}
      </div>
      <span>{unauthenticated ? "Требуется сессия" : "Недостаточно полномочий"}</span>
      <h1>
        {unauthenticated
          ? "Войдите, чтобы открыть центр управления"
          : "Эта зона доступна администраторам"}
      </h1>
      <p>{error.message}</p>
      {error.requestId ? <code>Request ID: {error.requestId}</code> : null}
      <div>
        <Link className={styles.primaryButton} href="/">
          <ArrowLeft size={15} /> На экран входа
        </Link>
      </div>
    </div>
  );
}

function EmptyState({
  title,
  description,
  compact = false,
}: {
  title: string;
  description?: string;
  compact?: boolean;
}) {
  return (
    <div className={`${styles.emptyState} ${compact ? styles.emptyCompact : ""}`}>
      <Inbox size={24} />
      <strong>{title}</strong>
      {description ? <span>{description}</span> : null}
    </div>
  );
}

function EmptyInline({ text }: { text: string }) {
  return (
    <div className={styles.emptyInline}>
      <CircleDot size={14} /> {text}
    </div>
  );
}

function ConfirmDialog({
  request,
  error,
  busy,
  onCancel,
  onConfirm,
}: {
  request: ConfirmRequest;
  error: string | null;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}) {
  const dialogRef = useModalFocus(onCancel, busy);
  return (
    <div
      className={styles.dialogBackdrop}
      role="presentation"
      onMouseDown={busy ? undefined : onCancel}
    >
      <section
        ref={dialogRef}
        className={styles.dialog}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby="confirm-dialog-description"
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <span
          className={
            request.tone === "danger" ? styles.dialogIconDanger : styles.dialogIcon
          }
        >
          {request.tone === "danger" ? (
            <ShieldAlert size={22} />
          ) : (
            <ShieldCheck size={22} />
          )}
        </span>
        <h2 id="confirm-dialog-title">{request.title}</h2>
        <p id="confirm-dialog-description">{request.description}</p>
        {error ? <p className={styles.inlineError} role="alert">{error}</p> : null}
        <div className={styles.dialogActions}>
          <button type="button" onClick={onCancel} disabled={busy}>
            Отмена
          </button>
          <button
            type="button"
            className={request.tone === "danger" ? styles.confirmDanger : styles.confirm}
            onClick={() => void onConfirm()}
            disabled={busy}
          >
            {busy ? <LoaderCircle className={styles.spin} size={15} /> : null}
            {request.confirmLabel}
          </button>
        </div>
      </section>
    </div>
  );
}

function InviteDialog({
  result,
  error,
  busy,
  viewerRole,
  onClose,
  onCopy,
  onSubmit,
}: {
  result: InviteResult | null;
  error: string | null;
  busy: boolean;
  viewerRole?: UserRole;
  onClose: () => void;
  onCopy: (value: string) => void;
  onSubmit: (values: {
    email: string;
    displayName?: string;
    role: UserRole;
    accountType: "internal" | "customer";
    expiresInHours: number;
  }) => Promise<void>;
}) {
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState<UserRole>("member");
  const accountType = "internal" as const;
  const [expiresInHours, setExpiresInHours] = useState("72");
  const dialogRef = useModalFocus(onClose, busy);
  const availableRoles: UserRole[] = roleOptions.filter(
    (option) =>
      option !== "owner" &&
      option !== "guest" &&
      (option !== "admin" || viewerRole === "owner"),
  );

  function submit(event: FormEvent) {
    event.preventDefault();
    void onSubmit({
      email: email.trim(),
      displayName: displayName.trim() || undefined,
      role,
      accountType,
      expiresInHours: Number(expiresInHours),
    });
  }

  return (
    <div
      className={styles.dialogBackdrop}
      role="presentation"
      onMouseDown={busy ? undefined : onClose}
    >
      <section
        ref={dialogRef}
        className={`${styles.dialog} ${styles.inviteDialog}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="invite-dialog-title"
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className={styles.dialogHeader}>
          <span className={styles.dialogIcon}>
            <UserPlus size={21} />
          </span>
          <div>
            <h2 id="invite-dialog-title">
              {result ? "Приглашение готово" : "Новое приглашение"}
            </h2>
            <p>
              {result
                ? "Ссылка показывается один раз. Передайте её получателю безопасным способом."
                : "Доступ будет ограничен выбранной ролью и сроком действия."}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Закрыть" disabled={busy}>
            <X size={18} />
          </button>
        </header>

        {result ? (
          <div className={styles.inviteResult}>
            <div className={styles.successSeal}>
              <CheckCircle2 size={24} />
              <span>
                <strong>{result.invitation.email}</strong>
                <small>
                  {roleLabels[invitationRole(result.invitation)]} · до{" "}
                  {formatDate(result.invitation.expiresAt)}
                </small>
              </span>
            </div>
            <label>
              <span>Одноразовая ссылка</span>
              <div className={styles.copyField}>
                <input readOnly value={result.inviteUrl} />
                <button type="button" onClick={() => onCopy(result.inviteUrl)}>
                  <Copy size={15} /> Копировать
                </button>
              </div>
            </label>
            <div className={styles.secretNotice}>
              <ShieldAlert size={16} />
              Не отправляйте ссылку в публичные каналы и не сохраняйте её в документах.
            </div>
            <button type="button" className={styles.primaryButton} onClick={onClose}>
              Готово
            </button>
          </div>
        ) : (
          <form className={styles.inviteForm} onSubmit={submit}>
            <div className={styles.formGrid}>
              <label>
                <span>Email</span>
                <input
                  required
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="name@example.com"
                />
              </label>
              <label>
                <span>Имя</span>
                <input
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  placeholder="Необязательно"
                />
              </label>
              <label>
                <span>Роль</span>
                <select
                  value={role}
                  onChange={(event) => setRole(event.target.value as UserRole)}
                >
                  {availableRoles.map((option) => (
                    <option value={option} key={option}>
                      {roleLabels[option]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Срок действия</span>
                <select
                  value={expiresInHours}
                  onChange={(event) => setExpiresInHours(event.target.value)}
                >
                  <option value="24">24 часа</option>
                  <option value="72">3 дня</option>
                  <option value="168">7 дней</option>
                </select>
              </label>
            </div>
            {error ? <p className={styles.inlineError} role="alert">{error}</p> : null}
            <div className={styles.dialogActions}>
              <button type="button" onClick={onClose} disabled={busy}>
                Отмена
              </button>
              <button type="submit" className={styles.confirm} disabled={busy || !email}>
                {busy ? (
                  <LoaderCircle className={styles.spin} size={15} />
                ) : (
                  <Link2 size={15} />
                )}
                Создать ссылку
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}

export function ResolveDialog({
  request,
  error,
  busy,
  onClose,
  onSubmit,
}: {
  request: ResolveRequest;
  error: string | null;
  busy: boolean;
  onClose: () => void;
  onSubmit: (resolution: string) => Promise<void>;
}) {
  const [resolution, setResolution] = useState("");
  const dialogRef = useModalFocus(onClose, busy);
  return (
    <div
      className={styles.dialogBackdrop}
      role="presentation"
      onMouseDown={busy ? undefined : onClose}
    >
      <section
        ref={dialogRef}
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="resolve-dialog-title"
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <span
          className={
            request.status === "resolved" ? styles.dialogIcon : styles.dialogIconDanger
          }
        >
          {request.status === "resolved" ? (
            <CheckCircle2 size={22} />
          ) : (
            <FileWarning size={22} />
          )}
        </span>
        <h2 id="resolve-dialog-title">
          {request.status === "resolved" ? "Зафиксировать решение" : "Отклонить жалобу"}
        </h2>
        <p>Комментарий попадёт в историю модерации и будет доступен аудиторам.</p>
        <label className={styles.resolutionField}>
          <span>Результат проверки</span>
          <textarea
            value={resolution}
            onChange={(event) => setResolution(event.target.value)}
            placeholder="Кратко опишите решение и принятые меры…"
            rows={4}
            maxLength={1000}
          />
          <small>Не менее 3 символов · {resolution.length} / 1000</small>
        </label>
        {error ? <p className={styles.inlineError} role="alert">{error}</p> : null}
        <div className={styles.dialogActions}>
          <button type="button" onClick={onClose} disabled={busy}>
            Отмена
          </button>
          <button
            type="button"
            className={request.status === "resolved" ? styles.confirm : styles.confirmDanger}
            disabled={busy || resolution.trim().length < 3}
            onClick={() => void onSubmit(resolution.trim())}
          >
            {busy ? <LoaderCircle className={styles.spin} size={15} /> : null}
            {request.status === "resolved" ? "Сохранить решение" : "Отклонить"}
          </button>
        </div>
      </section>
    </div>
  );
}
