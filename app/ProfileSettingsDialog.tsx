"use client";

import { PrivateMedia } from "./PrivateMedia";

import Image from "next/image";
import {
  Bell,
  BriefcaseBusiness,
  Check,
  ChevronRight,
  CircleUserRound,
  GitBranch,
  Headphones,
  ImagePlus,
  KeyRound,
  LoaderCircle,
  LogOut,
  MessageCircleMore,
  Mic2,
  Palette,
  Phone,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserRound,
  Video,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type FormEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { BackendAdapter, BasicProfile } from "./backend";
import styles from "./ProfileSettingsDialog.module.css";
import {
  getNotificationCapability,

  requestNotificationPermissionFromUserGesture,
  subscribeToPushNotifications,
  unsubscribeFromPushNotifications,
  type NotificationCapability,
} from "./notification-client";

export type ProfileModel = {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  jobTitle: string | null;
  bio: string | null;
  presenceState: "available" | "focus" | "away" | "dnd";
  statusEmoji: string | null;
  statusText: string | null;
  statusExpiresAt: string | null;
  accentColor: "sapphire" | "emerald" | "amethyst" | "coral" | "champagne";
  profileBadge: "none" | "expert" | "leader" | "creator" | "trusted";
  role: string;
  accountType: string;
  settings: {
    chatDensity: "comfortable" | "compact";
    chatWallpaper: "midnight" | "graphite" | "aurora" | "plain";
    motionEnabled: boolean;
    enterToSend: boolean;
    showMessagePreview: boolean;
    callNoiseSuppression: boolean;
    callAutoGain: boolean;
    callHdVideo: boolean;
    callMirrorVideo: boolean;
  };
  updatedAt: string;
};

type SettingsTab =
  | "profile"
  | "appearance"
  | "notifications"
  | "calls"
  | "access";

type NotificationPreferences = {
  pushEnabled: boolean;
  messageNotifications: boolean;
  callNotifications: boolean;
  showPreviews: boolean;
  soundEnabled: boolean;
  updatedAt: string | null;
};

type WebPushConfiguration = {
  configured: boolean;
  publicKey: string | null;
};
type ProviderAvailability = {
  local: boolean;
  github: boolean;
  google: boolean;
};

const statusPresets = [
  {
    value: "available",
    emoji: "●",
    title: "На связи",
    description: "Можно писать и звонить",
  },
  {
    value: "focus",
    emoji: "◐",
    title: "Фокус",
    description: "Только важные уведомления",
  },
  {
    value: "away",
    emoji: "◌",
    title: "Отошёл",
    description: "Ответ может занять время",
  },
  {
    value: "dnd",
    emoji: "—",
    title: "Не беспокоить",
    description: "Звонки и звук приглушены",
  },
] as const;

const tabs: Array<{
  id: SettingsTab;
  label: string;
  icon: typeof UserRound;
}> = [
  { id: "profile", label: "Профиль", icon: UserRound },
  { id: "appearance", label: "Интерфейс", icon: Palette },
  { id: "notifications", label: "Уведомления", icon: Bell },
  { id: "calls", label: "Звонки", icon: Headphones },
  { id: "access", label: "Доступ", icon: KeyRound },
];

const dialogFocusableSelector = [
  "a[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

export function ProfileSettingsDialog({
  backendAdapter,
  onNameSaved,
  onAvatarSaved,
  open,
  profile,
  authMethod,
  onClose,
  onSaved,
  onSignOut,
}: {
  backendAdapter: BackendAdapter;
  onNameSaved: (name: string) => void;
  onAvatarSaved: (url: string | null) => void;
  open: boolean;
  profile: ProfileModel | null;
  authMethod: "sites" | "session";
  onClose: () => void;
  onSaved: (profile: ProfileModel) => void;
  onSignOut?: () => void;
}) {
  const preview = backendAdapter.kind === "nestjs";
  const availableTabs = preview ? tabs.filter((item) => item.id === "profile" || item.id === "notifications") : tabs;
  const [tab, setTab] = useState<SettingsTab>("profile");
  const [basic, setBasic] = useState<BasicProfile | null>(null);
  const [preferencesReady, setPreferencesReady] = useState(false);
  const [draft, setDraft] = useState<ProfileModel | null>(profile);
  const [providers, setProviders] = useState<ProviderAvailability>({
    local: false,
    github: false,
    google: false,
  });
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [avatarVersion, setAvatarVersion] = useState(0);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [notificationBusy, setNotificationBusy] = useState(false);
  const [notificationCapability, setNotificationCapability] =
    useState<NotificationCapability>("unsupported");
  const [notificationPreferences, setNotificationPreferences] =
    useState<NotificationPreferences>({
      pushEnabled: true,
      messageNotifications: true,
      callNotifications: true,
      showPreviews: false,
      soundEnabled: true,
      updatedAt: null,
    });
  const [webPush, setWebPush] = useState<WebPushConfiguration>({
    configured: false,
    publicKey: null,
  });
  const [pushError, setPushError] = useState(false);
  const [browserSubscribed, setBrowserSubscribed] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [jobTitleExpanded, setJobTitleExpanded] = useState(
    Boolean(profile?.jobTitle),
  );
  const original = useRef<BasicProfile | null>(null);
  const [reload, setReload] = useState(0);
  const pendingSave = useRef(false);

  function editProfile(patch: import("@d-chat/contracts").UpdateProfileRequest) {
    setSaved(false);
    setError("");
    setBasic(current => current && { ...current, ...patch });
  }

  useEffect(() => {
    const expiry = basic?.statusExpiresAt;
    if (!open || !expiry) return;
    let timer: number;
    const deadline = Date.parse(expiry);
    function expire() {
      const remaining = deadline - Date.now();
      if (remaining > 0) {
        timer = window.setTimeout(expire, Math.min(remaining, 86400000));
        return;
      }
      const clear = { statusEmoji: null, statusText: null, statusExpiresAt: null };
      if (original.current && original.current.statusExpiresAt === expiry) original.current = { ...original.current, ...clear };
      setBasic(current => current && current.statusExpiresAt === expiry ? { ...current, ...clear } : current);
    }
    timer = window.setTimeout(expire, 0);
    return () => window.clearTimeout(timer);
  }, [open, basic?.statusExpiresAt]);

  const dialogRef = useRef<HTMLElement>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const load = async () => {
      setSaved(false);
      setError("");
      setLoading(true);
      setPreferencesReady(false);
      setPushError(false);
      setBrowserSubscribed(false);
      setWebPush({configured:false,publicKey:null});
      setBasic(null);
      try {
        const [
          basicProfile,
          profileResponse,
          providerResponse,
          notificationResponse,
          subscriptionResponse,
        ] = await Promise.all([
          backendAdapter.getBasicProfile?.(controller.signal),
          preview ? null : fetch("/api/profile", {
            credentials: "same-origin",
            cache: "no-store",
            signal: controller.signal,
          }),
          preview ? null : fetch("/api/auth/providers", {
            credentials: "same-origin",
            cache: "no-store",
            signal: controller.signal,
          }),
          backendAdapter.getNotificationPreferences(controller.signal),
          backendAdapter.pushRequest({signal:controller.signal}).catch(()=>null),
        ]);
        if (controller.signal.aborted) return;
        if (basicProfile) {
          original.current = basicProfile;
          setBasic(basicProfile);
          onNameSaved(basicProfile.displayName);
          onAvatarSaved(basicProfile.avatarUrl);
        }
        if (profileResponse?.ok) {
          const payload = (await profileResponse.json()) as {
            profile?: ProfileModel;
          };
          if (payload.profile) {
            setDraft(payload.profile);
            setJobTitleExpanded(Boolean(payload.profile.jobTitle));
            onSaved(payload.profile);
          }
        }
        if (providerResponse?.ok) {
          const payload = (await providerResponse.json()) as {
            providers?: ProviderAvailability;
          };
          if (payload.providers) setProviders(payload.providers);
        }
        if (notificationResponse.ok) {
          const payload = (await notificationResponse.json()) as {
            preferences?: NotificationPreferences;
          };
          if (payload.preferences) {
            if (controller.signal.aborted) return;
            setNotificationPreferences(payload.preferences);
            setPreferencesReady(true);
          } else if (preview) {
            throw new Error("Missing notification preferences");
          }
        }
        if (preview && !notificationResponse.ok) throw new Error("Failed to load notification preferences");
        let registered=false;
        if (subscriptionResponse?.ok) {
          const payload = (await subscriptionResponse.json()) as {
            webPush?: WebPushConfiguration;
            subscriptions?: unknown[];
          };
          registered=Boolean(payload.subscriptions?.length);
          if (payload.webPush) setWebPush(payload.webPush);
          else setPushError(true);
        } else setPushError(true);

        const capability = getNotificationCapability();
        setNotificationCapability(capability);
        if (
          capability !== "unsupported" &&
          capability !== "insecure" &&
          "serviceWorker" in navigator
        ) {
          void navigator.serviceWorker
            .getRegistration("/")
            .then((registration) => registration?.pushManager.getSubscription())
            .then((subscription) => {
              if (!controller.signal.aborted && subscription && registered) setBrowserSubscribed(true);
            })
            .catch(() => { if (!controller.signal.aborted) setPushError(true); });
        }
      } catch (loadError) {
        if (
          !(loadError instanceof DOMException && loadError.name === "AbortError")
        ) {
          setError("Не удалось загрузить настройки профиля.");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => controller.abort();
  }, [backendAdapter, onAvatarSaved, onNameSaved, onSaved, open, preview, reload]);


  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const timer = window.setTimeout(() => dialogRef.current?.focus(), 0);
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
        return;
      }
      if (event.key !== "Tab") return;

      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(dialogFocusableSelector),
      ).filter(
        (element) =>
          element.getAttribute("aria-hidden") !== "true" &&
          element.getClientRects().length > 0,
      );

      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }

      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const active = document.activeElement;
      if (
        event.shiftKey &&
        (active === first || active === dialog || !dialog.contains(active))
      ) {
        event.preventDefault();
        last.focus();
      } else if (
        !event.shiftKey &&
        (active === last || !dialog.contains(active))
      ) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKeyDown);
      if (previous?.isConnected) previous.focus();
    };
  }, [onClose, open]);

  const initials = useMemo(
    () =>
      (draft?.displayName ?? "D Chat")
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0])
        .join("")
        .toLocaleUpperCase("ru"),
    [draft?.displayName],
  );

  if (!open) return null;

  const update = <K extends keyof ProfileModel>(
    key: K,
    value: ProfileModel[K],
  ) => setDraft((current) => (current ? { ...current, [key]: value } : current));
  const updateSetting = <K extends keyof ProfileModel["settings"]>(
    key: K,
    value: ProfileModel["settings"][K],
  ) =>
    setDraft((current) =>
      current
        ? { ...current, settings: { ...current.settings, [key]: value } }
        : current,
    );

  async function changePreviewAvatar(file?: File) {
    if (!backendAdapter.mediaRequest || !basic || avatarBusy) return;
    const body = new FormData();
    if (file) body.append("file", file);
    setAvatarBusy(true);
    setError("");
    try {
      const result = await backendAdapter.mediaRequest("/profile/avatar", file ? {method:"POST",body} : {method:"DELETE"});
      if (!result.ok) throw new Error();
      const { profile } = await result.json() as {profile: BasicProfile};
      setBasic(current => current && {...current, avatarUrl: profile.avatarUrl});
      onAvatarSaved(profile.avatarUrl);
      setAvatarVersion(version => version + 1);
    } catch { setError("Не удалось изменить фото. Выберите JPEG, PNG, GIF или WebP до 5 МБ."); }
    finally { setAvatarBusy(false); }
  }

  async function saveProfile(event: FormEvent) {
    event.preventDefault();
    if (saving || tab === "notifications") return;
    if (preview && basic && backendAdapter.updateProfile && original.current) {
      if (pendingSave.current || avatarBusy) return;
      const keys = ["displayName", "jobTitle", "bio", "presenceState", "statusEmoji",
        "statusText", "statusExpiresAt", "accentColor", "profileBadge"] as const;
      const changes = keys.filter(key => original.current?.[key] !== basic[key]);
      if (!changes.length) return;
      pendingSave.current = true;
      setSaving(true);
      setSaved(false);
      setError("");
      try {
        const patch = Object.fromEntries(changes.map(key => [key, basic[key]]));
        const updated = await backendAdapter.updateProfile(patch);
        original.current = updated;
        setBasic(updated);
        onNameSaved(updated.displayName);
        setSaved(true);
      } catch {
        setError("Профиль не сохранён. Повторите попытку.");
      } finally {
        pendingSave.current = false;
        setSaving(false);
      }
      return;
    }
    if (!draft || preview) return;
    setSaving(true);
    setSaved(false);
    setError("");
    try {
      const response = await fetch("/api/profile", {
        method: "PATCH",
        credentials: "same-origin",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          displayName: draft.displayName,
          jobTitle: draft.jobTitle,
          bio: draft.bio,
          presenceState: draft.presenceState,
          statusEmoji: draft.statusEmoji,
          statusText: draft.statusText,
          statusExpiresAt: draft.statusExpiresAt,
          accentColor: draft.accentColor,
          profileBadge: draft.profileBadge,
          ...draft.settings,
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        profile?: ProfileModel;
        error?: { message?: string };
      };
      if (!response.ok || !payload.profile) {
        throw new Error(payload.error?.message ?? "Настройки не сохранены.");
      }
      setDraft(payload.profile);
      onSaved(payload.profile);
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2200);
    } catch (saveError) {
      setError(
        saveError instanceof Error
          ? saveError.message
          : "Настройки не сохранены.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function patchNotificationPreferences(
    patch: Partial<
      Pick<
        NotificationPreferences,
        | "pushEnabled"
        | "messageNotifications"
        | "callNotifications"
        | "showPreviews"
        | "soundEnabled"
      >
    >,
  ): Promise<void> {
    const response = await backendAdapter.updateNotificationPreferences(patch);
    const payload = (await response.json().catch(() => ({}))) as {
      preferences?: NotificationPreferences;
      error?: { message?: string };
    };
    if (!response.ok || !payload.preferences) {
      throw new Error(
        payload.error?.message || "Не удалось сохранить настройки уведомлений.",
      );
    }
    setNotificationPreferences(payload.preferences);
    setSaved(true);
  }

  async function enableBrowserNotifications(): Promise<void> {
    if (notificationBusy || !webPush.publicKey) return;
    setNotificationBusy(true);
    setSaved(false);
    setError("");
    try {
      let permission = Notification.permission;
      if (permission === "default") {
        permission = await requestNotificationPermissionFromUserGesture();
      }
      setNotificationCapability(getNotificationCapability());
      if (permission !== "granted") {
        throw new Error(
          permission === "denied"
            ? "Уведомления заблокированы в настройках браузера."
            : "Разрешение на уведомления не выдано.",
        );
      }
      await subscribeToPushNotifications(webPush.publicKey, backendAdapter.pushRequest);
      await patchNotificationPreferences({ pushEnabled: true });
      setBrowserSubscribed(true);
    } catch (notificationError) {
      setError(
        notificationError instanceof Error
          ? notificationError.message
          : "Не удалось включить уведомления.",
      );
    } finally {
      setNotificationBusy(false);
    }
  }

  async function disableBrowserNotifications(): Promise<void> {
    if (notificationBusy) return;
    setNotificationBusy(true);
    setSaved(false);
    setError("");
    try {
      await unsubscribeFromPushNotifications(backendAdapter.pushRequest);
      setBrowserSubscribed(false);
      setSaved(true);
    } catch (notificationError) {
      setError(
        notificationError instanceof Error
          ? notificationError.message
          : "Не удалось отключить уведомления.",
      );
    } finally {
      setNotificationBusy(false);
    }
  }

  function updateNotificationPreference(
    patch: Parameters<typeof patchNotificationPreferences>[0],
  ): void {
    if (notificationBusy) return;
    setNotificationBusy(true);
    setSaved(false);
    setError("");
    void patchNotificationPreferences(patch)
      .catch((notificationError) => {
        setError(
          notificationError instanceof Error
            ? notificationError.message
            : "Не удалось сохранить настройки уведомлений.",
        );
      })
      .finally(() => setNotificationBusy(false));
  }

  async function uploadAvatar(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || avatarBusy) return;
    setAvatarBusy(true);
    setError("");
    try {
      const form = new FormData();
      form.set("file", file);
      const response = await fetch("/api/profile/avatar", {
        method: "POST",
        credentials: "same-origin",
        headers: { accept: "application/json" },
        body: form,
      });
      const payload = (await response.json().catch(() => ({}))) as {
        profile?: ProfileModel;
        error?: { message?: string };
      };
      if (!response.ok || !payload.profile) {
        throw new Error(
          payload.error?.message ?? "Не удалось загрузить аватар.",
        );
      }
      setDraft(payload.profile);
      onSaved(payload.profile);
    } catch (avatarError) {
      setError(
        avatarError instanceof Error
          ? avatarError.message
          : "Не удалось загрузить аватар.",
      );
    } finally {
      setAvatarBusy(false);
    }
  }

  async function deleteAvatar() {
    if (avatarBusy || !draft?.avatarUrl) return;
    setAvatarBusy(true);
    setError("");
    try {
      const response = await fetch("/api/profile/avatar", {
        method: "DELETE",
        credentials: "same-origin",
        headers: { accept: "application/json" },
      });
      const payload = (await response.json().catch(() => ({}))) as {
        profile?: ProfileModel;
        error?: { message?: string };
      };
      if (!response.ok || !payload.profile) {
        throw new Error(payload.error?.message ?? "Не удалось удалить аватар.");
      }
      setDraft(payload.profile);
      onSaved(payload.profile);
    } catch (avatarError) {
      setError(
        avatarError instanceof Error
          ? avatarError.message
          : "Не удалось удалить аватар.",
      );
    } finally {
      setAvatarBusy(false);
    }
  }

  const notificationUnavailable =
    !webPush.configured ||
    !webPush.publicKey ||
    notificationCapability === "unsupported" ||
    notificationCapability === "insecure";
  const notificationStatus = !webPush.configured
    ? "Сервис уведомлений ещё не настроен на сервере"
    : notificationCapability === "unsupported"
      ? "Этот браузер не поддерживает Web Push"
      : notificationCapability === "insecure"
        ? "Уведомления доступны только через защищённое соединение"
        : notificationCapability === "denied"
          ? "Уведомления заблокированы в настройках браузера"
          : browserSubscribed && notificationPreferences.pushEnabled
            ? "Уведомления активны на этом устройстве"
            : browserSubscribed
              ? "Push приостановлен для вашего аккаунта"
              : "Включите уведомления для этого устройства";
  const settingsStatus = error
    ? error
    : notificationBusy
      ? "Сохраняем настройки уведомлений…"
      : saved
        ? "Настройки сохранены"
        : tab === "notifications"
          ? "Изменения применяются сразу"
          : "Настройки профиля защищены";

  return (
    <div className={`settings-layer ${styles.root}`}>
      <button
        type="button"
        className="settings-scrim"
        aria-label="Закрыть настройки"
        onClick={onClose}
      />
      <section
        ref={dialogRef}
        className="settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Настройки DChat"
        tabIndex={-1}
      >
        <aside className="settings-nav">
          <header>
            <span className="settings-brand-mark">D</span>
            <span>
              <small>DChat</small>
              <strong>Настройки</strong>
            </span>
          </header>
          <label className={styles.mobileSection}>
            <span>Раздел настроек</span>
            <select value={tab} onChange={(event) => setTab(event.target.value as SettingsTab)}>
              {availableTabs.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          <nav aria-label="Разделы настроек">
            {availableTabs.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  type="button"
                  key={item.id}
                  className={tab === item.id ? "is-active" : ""}
                  aria-label={`Раздел настроек: ${item.label}`}
                  aria-current={tab === item.id ? "page" : undefined}
                  onClick={() => setTab(item.id)}
                >
                  <Icon size={17} />
                  <span>{item.label}</span>
                  <ChevronRight size={14} />
                </button>
              );
            })}
          </nav>
          <div className="settings-security">
            <ShieldCheck size={16} />
            <span>
              <strong>Защищённый профиль</strong>
              <small>Данные синхронизируются безопасно</small>
            </span>
          </div>
        </aside>

        <form className="settings-content" onSubmit={saveProfile}>
          <header className="settings-content-head">
            <span>
              <small>Личные настройки</small>
              <strong>{tabs.find((item) => item.id === tab)?.label}</strong>
            </span>
            <button type="button" onClick={onClose} aria-label="Закрыть">
              <X size={19} />
            </button>
          </header>

          {loading || (!preview && !draft) ? (
            <div className="settings-loading" role="status">
              <LoaderCircle size={22} />
              Загружаем настройки…
            </div>
          ) : (
            <div className="settings-scroll">
              {preview && !basic && error && (
                <button type="button" onClick={() => setReload(value => value + 1)}>Повторить загрузку</button>
              )}
              {basic && tab === "profile" && (
                <>
                <div className="settings-fields profile-primary-fields">
                  <div className="profile-editor-hero">
                    <div className={`profile-avatar-preview accent-${basic.accentColor}`}>
                      <PrivateMedia key={avatarVersion} src={basic.avatarUrl} fallback={basic.displayName.slice(0, 1)}>
                        {url => <Image src={url} alt="Фото профиля" width={96} height={96} unoptimized />}
                      </PrivateMedia>
                    </div>
                    <div className="avatar-actions">
                      <input ref={avatarInputRef} type="file" hidden accept="image/png,image/jpeg,image/gif,image/webp"
                        onChange={event => {
                          const file = event.target.files?.[0];
                          event.target.value = "";
                          if (file) void changePreviewAvatar(file);
                        }} />
                      <button type="button" disabled={avatarBusy || saving} onClick={() => avatarInputRef.current?.click()}>Выбрать фото</button>
                      {basic.avatarUrl && <button type="button" disabled={avatarBusy || saving} onClick={() => void changePreviewAvatar()}>Удалить фото</button>}
                    </div>
                  </div>
                  <label>
                    <span>Имя и фамилия</span>
                    <input
                      value={basic.displayName}
                      onChange={(event) => {
                        setSaved(false);
                        setBasic({ ...basic, displayName: event.target.value });
                      }}
                      minLength={2}
                      maxLength={80}
                      disabled={saving}
                      required
                    />
                  </label>
                  <label>
                    <span>Электронная почта</span>
                    <input value={basic.email} readOnly />
                  </label>
                  <label>
                    <span>Должность</span>
                    <input maxLength={80} disabled={saving} value={basic.jobTitle ?? ""}
                      onChange={event => editProfile({jobTitle: event.target.value})} />
                  </label>
                </div>
                <label className="settings-textarea">
                  <span>О себе</span>
                  <textarea rows={3} maxLength={280} disabled={saving} value={basic.bio ?? ""}
                    onChange={event => editProfile({bio: event.target.value})} />
                </label>
                <div className="settings-fields two-columns">
                  <label>
                    <span>Присутствие вручную</span>
                    <select value={basic.presenceState} disabled={saving}
                      onChange={event => editProfile({presenceState: event.target.value as BasicProfile["presenceState"]})}>
                      {statusPresets.map(item => <option key={item.value} value={item.value}>{item.title}</option>)}
                    </select>
                  </label>
                  <label>
                    <span>Срок статуса</span>
                    <select disabled={saving} value={basic.statusExpiresAt ?? "never"}
                      onChange={event => editProfile({statusExpiresAt: statusExpiryFromPreset(event.target.value)})}>
                      {basic.statusExpiresAt && <option value={basic.statusExpiresAt}>
                        До {new Date(basic.statusExpiresAt).toLocaleString("ru-RU")}
                      </option>}
                      <option value="never">Не очищать</option>
                      <option value="hour">Через час</option>
                      <option value="four-hours">Через 4 часа</option>
                      <option value="day">Через сутки</option>
                    </select>
                  </label>
                  <label>
                    <span>Эмодзи</span>
                    <input maxLength={16} disabled={saving} value={basic.statusEmoji ?? ""}
                      onChange={event => editProfile({statusEmoji: event.target.value})} />
                  </label>
                  <label>
                    <span>Персональный статус</span>
                    <input maxLength={80} disabled={saving} value={basic.statusText ?? ""}
                      onChange={event => editProfile({statusText: event.target.value})} />
                  </label>
                  <label>
                    <span>Цвет профиля</span>
                    <select disabled={saving} value={basic.accentColor}
                      onChange={event => editProfile({accentColor: event.target.value as BasicProfile["accentColor"]})}>
                      <option value="sapphire">Сапфир</option>
                      <option value="emerald">Изумруд</option>
                      <option value="amethyst">Аметист</option>
                      <option value="coral">Коралл</option>
                      <option value="champagne">Шампань</option>
                    </select>
                  </label>
                  <label>
                    <span>Знак профиля</span>
                    <select disabled={saving} value={basic.profileBadge}
                      onChange={event => editProfile({profileBadge: event.target.value as BasicProfile["profileBadge"]})}>
                      <option value="none">Без знака</option>
                      <option value="expert">Эксперт</option>
                      <option value="leader">Лидер</option>
                      <option value="creator">Создатель</option>
                      <option value="trusted">Доверие</option>
                    </select>
                    <small>Декоративный знак, не даёт прав</small>
                  </label>
                </div>
                </>
              )}
              {draft && tab === "profile" && (
                <>
                  <section className="profile-editor-hero">
                    <div
                      className={`profile-avatar-preview accent-${draft.accentColor}`}
                    >
                      {draft.avatarUrl ? (
                        <Image
                          src={draft.avatarUrl}
                          alt=""
                          fill
                          sizes="104px"
                          unoptimized
                        />
                      ) : (
                        <span>{initials}</span>
                      )}
                      <i
                        className={`presence-indicator presence-${draft.presenceState}`}
                      />
                    </div>
                    <span className="profile-hero-copy">
                      <em className="profile-hero-kicker">Ваш профиль</em>
                      <strong>{draft.displayName}</strong>
                      <small>{draft.email}</small>
                      {draft.jobTitle && (
                        <span className="profile-role-chip">
                          <BriefcaseBusiness size={13} />
                          {draft.jobTitle}
                        </span>
                      )}
                      <div className="avatar-actions">
                        <input
                          ref={avatarInputRef}
                          type="file"
                          accept="image/jpeg,image/png,image/webp,image/gif"
                          hidden
                          onChange={uploadAvatar}
                        />
                        <button
                          type="button"
                          onClick={() => avatarInputRef.current?.click()}
                          disabled={avatarBusy}
                        >
                          {avatarBusy ? (
                            <LoaderCircle size={15} />
                          ) : (
                            <ImagePlus size={15} />
                          )}
                          Загрузить
                        </button>
                        {draft.avatarUrl && (
                          <button
                            type="button"
                            className="is-danger"
                            onClick={() => void deleteAvatar()}
                            disabled={avatarBusy}
                          >
                            <Trash2 size={15} />
                            Удалить
                          </button>
                        )}
                      </div>
                      <em className="profile-avatar-hint">
                        JPEG, PNG, WebP или GIF · до 5 МБ
                      </em>
                    </span>
                  </section>

                  <div className="settings-fields profile-primary-fields">
                    <label>
                      <span>Имя и фамилия</span>
                      <input
                        value={draft.displayName}
                        onChange={(event) =>
                          update(
                            "displayName",
                            event.target.value.slice(0, 80),
                          )
                        }
                        minLength={2}
                        required
                      />
                    </label>
                    {jobTitleExpanded ? (
                      <div className="profile-optional-field">
                        <label>
                          <span>
                            Должность <em>необязательно</em>
                          </span>
                          <input
                            value={draft.jobTitle ?? ""}
                            onChange={(event) =>
                              update(
                                "jobTitle",
                                event.target.value.slice(0, 80),
                              )
                            }
                            placeholder="Например, дизайнер"
                          />
                        </label>
                        <button
                          type="button"
                          className="profile-remove-field"
                          onClick={() => {
                            update("jobTitle", null);
                            setJobTitleExpanded(false);
                          }}
                        >
                          Убрать
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="profile-add-field"
                        onClick={() => setJobTitleExpanded(true)}
                      >
                        <span>
                          <Plus size={18} />
                        </span>
                        <span>
                          <strong>Добавить должность</strong>
                          <small>
                            Необязательно — укажите её, только если хотите
                          </small>
                        </span>
                        <ChevronRight size={16} />
                      </button>
                    )}
                  </div>
                  <label className="settings-textarea">
                    <span>О себе</span>
                    <textarea
                      value={draft.bio ?? ""}
                      onChange={(event) =>
                        update("bio", event.target.value.slice(0, 280))
                      }
                      rows={3}
                      placeholder="Расскажите немного о себе, интересах или занятиях"
                    />
                    <small>{draft.bio?.length ?? 0} / 280</small>
                  </label>

                  <section className="settings-section">
                    <div className="settings-section-title">
                      <span>
                        <strong>Присутствие</strong>
                        <small>Отображается рядом с аватаром и в чатах</small>
                      </span>
                    </div>
                    <div className="presence-grid">
                      {statusPresets.map((status) => (
                        <button
                          type="button"
                          key={status.value}
                          className={
                            draft.presenceState === status.value
                              ? "is-active"
                              : ""
                          }
                          onClick={() =>
                            update("presenceState", status.value)
                          }
                        >
                          <i className={`presence-${status.value}`}>
                            {status.emoji}
                          </i>
                          <span>
                            <strong>{status.title}</strong>
                            <small>{status.description}</small>
                          </span>
                          {draft.presenceState === status.value && (
                            <Check size={15} />
                          )}
                        </button>
                      ))}
                    </div>
                  </section>

                  <div className="settings-fields status-fields">
                    <label>
                      <span>Эмодзи</span>
                      <input
                        value={draft.statusEmoji ?? ""}
                        onChange={(event) =>
                          update(
                            "statusEmoji",
                            event.target.value.slice(0, 16),
                          )
                        }
                        placeholder="⚡"
                      />
                    </label>
                    <label>
                      <span>Персональный статус</span>
                      <input
                        value={draft.statusText ?? ""}
                        onChange={(event) =>
                          update(
                            "statusText",
                            event.target.value.slice(0, 80),
                          )
                        }
                        placeholder="Запускаю релиз"
                      />
                    </label>
                    <label>
                      <span>Срок статуса</span>
                      <select
                        value={
                          draft.statusExpiresAt
                            ? expiryPreset(draft.statusExpiresAt)
                            : "never"
                        }
                        onChange={(event) =>
                          update(
                            "statusExpiresAt",
                            statusExpiryFromPreset(event.target.value),
                          )
                        }
                      >
                        <option value="never">Не очищать</option>
                        <option value="hour">Через час</option>
                        <option value="four-hours">Через 4 часа</option>
                        <option value="day">Через сутки</option>
                      </select>
                    </label>
                  </div>
                </>
              )}

              {draft && tab === "appearance" && (
                <>
                  <section className="settings-section">
                    <div className="settings-section-title">
                      <span>
                        <strong>Цвет профиля</strong>
                        <small>Акцент аватара и персональных элементов</small>
                      </span>
                    </div>
                    <div className="accent-picker">
                      {(
                        [
                          "sapphire",
                          "emerald",
                          "amethyst",
                          "coral",
                          "champagne",
                        ] as const
                      ).map((color) => (
                        <button
                          type="button"
                          key={color}
                          className={`accent-${color} ${
                            draft.accentColor === color ? "is-active" : ""
                          }`}
                          onClick={() => update("accentColor", color)}
                          aria-label={`Выбрать акцент ${color}`}
                        >
                          {draft.accentColor === color && <Check size={16} />}
                        </button>
                      ))}
                    </div>
                  </section>
                  <div className="settings-fields two-columns">
                    <label>
                      <span>Знак профиля</span>
                      <select
                        value={draft.profileBadge}
                        onChange={(event) =>
                          update(
                            "profileBadge",
                            event.target.value as ProfileModel["profileBadge"],
                          )
                        }
                      >
                        <option value="none">Без знака</option>
                        <option value="expert">Эксперт</option>
                        <option value="leader">Лидер</option>
                        <option value="creator">Создатель</option>
                        <option value="trusted">Проверенный</option>
                      </select>
                    </label>
                    <label>
                      <span>Плотность чатов</span>
                      <select
                        value={draft.settings.chatDensity}
                        onChange={(event) =>
                          updateSetting(
                            "chatDensity",
                            event.target.value as "comfortable" | "compact",
                          )
                        }
                      >
                        <option value="comfortable">Комфортная</option>
                        <option value="compact">Компактная</option>
                      </select>
                    </label>
                  </div>
                  <section className="settings-section">
                    <div className="settings-section-title">
                      <span>
                        <strong>Фон переписки</strong>
                        <small>Светлые варианты в единой палитре DChat</small>
                      </span>
                    </div>
                    <div className="wallpaper-grid">
                      {(
                        ["midnight", "graphite", "aurora", "plain"] as const
                      ).map((wallpaper) => (
                        <button
                          type="button"
                          key={wallpaper}
                          className={`wallpaper-${wallpaper} ${
                            draft.settings.chatWallpaper === wallpaper
                              ? "is-active"
                              : ""
                          }`}
                          onClick={() =>
                            updateSetting("chatWallpaper", wallpaper)
                          }
                        >
                          <i />
                          <span>
                            {wallpaper === "midnight"
                              ? "Туман"
                              : wallpaper === "graphite"
                                ? "Сетка"
                                : wallpaper === "aurora"
                                  ? "Аврора"
                                  : "Белый"}
                          </span>
                          {draft.settings.chatWallpaper === wallpaper && (
                            <Check size={14} />
                          )}
                        </button>
                      ))}
                    </div>
                  </section>
                  <SettingsSwitch
                    icon={Sparkles}
                    title="Анимации интерфейса"
                    description="Плавные статусы, переходы и микроэффекты"
                    checked={draft.settings.motionEnabled}
                    onChange={(value) =>
                      updateSetting("motionEnabled", value)
                    }
                  />
                  <SettingsSwitch
                    icon={Bell}
                    title="Превью сообщений"
                    description="Показывать последнюю реплику в списке чатов"
                    checked={draft.settings.showMessagePreview}
                    onChange={(value) =>
                      updateSetting("showMessagePreview", value)
                    }
                  />
                  <SettingsSwitch
                    icon={CircleUserRound}
                    title="Enter отправляет сообщение"
                    description="Shift + Enter всегда создаёт новую строку"
                    checked={draft.settings.enterToSend}
                    onChange={(value) =>
                      updateSetting("enterToSend", value)
                    }
                  />
                </>
              )}

              {tab === "notifications" && (
                <>
                  <section className="notification-settings-hero">
                    <span className="notification-settings-icon">
                      <Bell size={24} />
                    </span>
                    <div>
                      <strong role="status">{pushError ? "Не удалось загрузить подписки" : notificationStatus}</strong>
                      <small>
                        Разрешение запрашивается только после вашего нажатия и
                        действует отдельно на каждом устройстве.
                      </small>
                    </div>
                    {pushError ? (
                      <button type="button" className="notification-device-action" onClick={()=>setReload(value=>value+1)}>Повторить</button>
                    ) : browserSubscribed ? (
                      <button
                        type="button"
                        className="notification-device-action is-secondary"
                        disabled={notificationBusy}
                        onClick={() => void disableBrowserNotifications()}
                      >
                        {notificationBusy ? "Удаляем…" : "Убрать устройство"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="notification-device-action"
                        disabled={
                          notificationBusy ||
                          notificationUnavailable ||
                          notificationCapability === "denied"
                        }
                        onClick={() => void enableBrowserNotifications()}
                      >
                        {notificationBusy ? "Подключаем…" : "Включить"}
                      </button>
                    )}
                  </section>

                  <section className="settings-section">
                    <div className="settings-section-title">
                      <span>
                        <strong>Что присылать</strong>
                        <small>
                          Настройки синхронизируются между вашими устройствами
                        </small>
                      </span>
                    </div>
                    <SettingsSwitch
                      icon={Bell}
                      title="Push-уведомления"
                      description="Главный выключатель уведомлений для вашего аккаунта"
                      checked={notificationPreferences.pushEnabled}
                      disabled={notificationBusy || (preview && !preferencesReady)}
                      onChange={(value) =>
                        updateNotificationPreference({ pushEnabled: value })
                      }
                    />
                    <SettingsSwitch
                      icon={MessageCircleMore}
                      title="Новые сообщения"
                      description="Сообщать о новых репликах в активных чатах"
                      checked={notificationPreferences.messageNotifications}
                      disabled={notificationBusy || (preview && !preferencesReady)}
                      onChange={(value) =>
                        updateNotificationPreference({
                          messageNotifications: value,
                        })
                      }
                    />
                    <SettingsSwitch
                      icon={Phone}
                      title="Входящие звонки"
                      description="Показывать звонок, когда DChat находится в фоне"
                      checked={notificationPreferences.callNotifications}
                      disabled={notificationBusy || (preview && !preferencesReady)}
                      onChange={(value) =>
                        updateNotificationPreference({
                          callNotifications: value,
                        })
                      }
                    />
                  </section>

                  <section className="settings-section">
                    <div className="settings-section-title">
                      <span>
                        <strong>Конфиденциальность</strong>
                        <small>
                          По умолчанию текст переписки скрыт на экране блокировки
                        </small>
                      </span>
                    </div>
                    <SettingsSwitch
                      icon={ShieldCheck}
                      title="Показывать текст сообщения"
                      description="Добавлять отправителя и короткое превью в push"
                      checked={notificationPreferences.showPreviews}
                      disabled={notificationBusy || (preview && !preferencesReady)}
                      onChange={(value) =>
                        updateNotificationPreference({ showPreviews: value })
                      }
                    />
                    <SettingsSwitch
                      icon={Bell}
                      title="Звук уведомления"
                      description="Разрешить системный звук для push-уведомлений"
                      checked={notificationPreferences.soundEnabled}
                      disabled={notificationBusy || (preview && !preferencesReady)}
                      onChange={(value) =>
                        updateNotificationPreference({ soundEnabled: value })
                      }
                    />
                  </section>

                  {notificationCapability === "denied" && (
                    <p className="settings-note is-warning">
                      Разрешите уведомления для DChat в настройках браузера, затем
                      снова откройте этот раздел.
                    </p>
                  )}
                </>
              )}

              {draft && tab === "calls" && (
                <>
                  <div className="call-settings-hero">
                    <span>
                      <Video size={24} />
                    </span>
                    <div>
                      <strong>Студийное качество связи</strong>
                      <small>
                        Эти параметры применяются к следующему звонку и
                        видеозвонку
                      </small>
                    </div>
                  </div>
                  <SettingsSwitch
                    icon={Mic2}
                    title="Подавление фонового шума"
                    description="Фильтровать постоянный шум и эхо"
                    checked={draft.settings.callNoiseSuppression}
                    onChange={(value) =>
                      updateSetting("callNoiseSuppression", value)
                    }
                  />
                  <SettingsSwitch
                    icon={Mic2}
                    title="Автоматическая громкость"
                    description="Выравнивать тихую и громкую речь"
                    checked={draft.settings.callAutoGain}
                    onChange={(value) =>
                      updateSetting("callAutoGain", value)
                    }
                  />
                  <SettingsSwitch
                    icon={Video}
                    title="HD-видео"
                    description="До 1280×720 при достаточной пропускной способности"
                    checked={draft.settings.callHdVideo}
                    onChange={(value) => updateSetting("callHdVideo", value)}
                  />
                  <SettingsSwitch
                    icon={CircleUserRound}
                    title="Зеркальный предпросмотр"
                    description="Отражать только ваше локальное видео"
                    checked={draft.settings.callMirrorVideo}
                    onChange={(value) =>
                      updateSetting("callMirrorVideo", value)
                    }
                  />
                  <p className="settings-note">
                    Выбор конкретного микрофона, камеры и динамика доступен
                    прямо во время звонка.
                  </p>
                </>
              )}

              {draft && tab === "access" && (
                <>
                  <section className="access-account-card">
                    <span className={`accent-${draft.accentColor}`}>
                      {draft.avatarUrl ? (
                        <Image
                          src={draft.avatarUrl}
                          alt=""
                          fill
                          sizes="52px"
                          unoptimized
                        />
                      ) : (
                        initials
                      )}
                    </span>
                    <div>
                      <small>Текущая учётная запись</small>
                      <strong>{draft.email}</strong>
                      <em>
                        {authMethod === "sites"
                          ? "Вход через ChatGPT"
                          : "Сессия DChat"}
                      </em>
                    </div>
                    <ShieldCheck size={18} />
                  </section>
                  <section className="settings-section">
                    <div className="settings-section-title">
                      <span>
                        <strong>Способы входа</strong>
                        <small>
                          Подключите Google или GitHub, если вам так удобнее
                        </small>
                      </span>
                    </div>
                    <div className="provider-settings">
                      <ProviderRow
                        provider="google"
                        enabled={providers.google}
                      />
                      <ProviderRow
                        provider="github"
                        enabled={providers.github}
                      />
                      <div className="provider-row">
                        <span className="provider-local">
                          <KeyRound size={18} />
                        </span>
                        <span>
                          <strong>Email и пароль</strong>
                          <small>
                            {providers.local
                              ? "Регистрация и вход доступны"
                              : "Не настроено администратором"}
                          </small>
                        </span>
                        <b className={providers.local ? "is-ready" : ""}>
                          {providers.local ? "Активно" : "Недоступно"}
                        </b>
                      </div>
                    </div>
                  </section>
                  <section className="access-security-copy">
                    <ShieldCheck size={20} />
                    <span>
                      <strong>Безопасность аккаунта</strong>
                      <small>
                        Сессии хранятся только в HttpOnly cookie. Все изменения
                        профиля, входы и выходы фиксируются в журнале аудита.
                      </small>
                    </span>
                  </section>
                  {onSignOut && (
                    <button
                      type="button"
                      className="settings-signout"
                      onClick={onSignOut}
                    >
                      <LogOut size={17} />
                      Завершить текущую сессию
                    </button>
                  )}
                </>
              )}
            </div>
          )}

          <footer className="settings-footer">
            <span
              className={error ? "is-error" : saved ? "is-saved" : ""}
              aria-live={error ? "assertive" : "polite"}
              role={error ? "alert" : "status"}
              title={settingsStatus}
            >
              {!error &&
                (saved ? <Check size={17} /> : <ShieldCheck size={17} />)}
              {settingsStatus}
            </span>
            {tab === "notifications" ? (
              <button
                type="button"
                className="settings-save"
                onClick={onClose}
              >
                Готово
              </button>
            ) : (
              <>
                <button type="button" onClick={onClose}>
                  Отмена
                </button>
                <button
                  type="submit"
                  className="settings-save"
                  disabled={saving || loading || (preview ? avatarBusy || !basic || basic.displayName.trim().length < 2 : !draft)}
                >
                  {saving ? <LoaderCircle size={16} /> : <Check size={16} />}
                  {saving ? "Сохраняем…" : "Сохранить"}
                </button>
              </>
            )}
          </footer>
        </form>
      </section>
    </div>
  );
}

function SettingsSwitch({
  icon: Icon,
  title,
  description,
  checked,
  disabled = false,
  onChange,
}: {
  icon: typeof Bell;
  title: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="settings-switch">
      <span>
        <Icon size={17} />
      </span>
      <span>
        <strong>{title}</strong>
        <small>{description}</small>
      </span>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <i />
    </label>
  );
}

function ProviderRow({
  provider,
  enabled,
}: {
  provider: "google" | "github";
  enabled: boolean;
}) {
  const label = provider === "google" ? "Google Workspace" : "GitHub";
  return (
    <div className="provider-row">
      <span className={`provider-${provider}`}>
        {provider === "google" ? <b>G</b> : <GitBranch size={19} />}
      </span>
      <span>
        <strong>{label}</strong>
        <small>
          {enabled
            ? "Можно использовать для входа"
            : "Ожидает OAuth-настройки администратора"}
        </small>
      </span>
      {enabled ? (
        <a href={`/api/auth/oauth/${provider}/start?returnTo=%2F`}>
          Подключить
        </a>
      ) : (
        <b>Недоступно</b>
      )}
    </div>
  );
}

function statusExpiryFromPreset(value: string): string | null {
  const duration =
    value === "hour"
      ? 60 * 60 * 1000
      : value === "four-hours"
        ? 4 * 60 * 60 * 1000
        : value === "day"
          ? 24 * 60 * 60 * 1000
          : 0;
  return duration ? new Date(Date.now() + duration).toISOString() : null;
}

function expiryPreset(value: string): string {
  const remaining = Date.parse(value) - Date.now();
  if (remaining <= 90 * 60 * 1000) return "hour";
  if (remaining <= 6 * 60 * 60 * 1000) return "four-hours";
  return "day";
}
