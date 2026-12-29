"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  Clock3,
  Eye,
  EyeOff,
  LoaderCircle,
  LockKeyhole,
  Mail,
  MessageCircle,
  Phone,
  Pin,
  ShieldCheck,
  Sparkles,
  UserRound,
  Video,
} from "lucide-react";
import { RecoveryForm } from "./RecoveryForm";
import { createBackendAdapter } from "./backend";
import { DChatShell } from "./DChatShell";
import { detachPushSubscriptionForSignOut, installPushSubscriptionResync } from "./notification-client";
import "./auth-premium.css";

type ViewerIdentity = {
  id?: string;
  displayName: string;
  email: string;
  role?: string;
};

type AuthMethod = "sites" | "session";
type AuthState =
  | { status: "checking" | "unavailable"; viewer: null; method: null }
  | { status: "anonymous"; viewer: null; method: null }
  | {
      status: "authenticated";
      viewer: ViewerIdentity;
      method: AuthMethod;
    };

type ProviderAvailability = {
  local: boolean;
  github: boolean;
  google: boolean;
};

type AuthResponse = {
  emailRegistrationAvailable?: boolean;
  verification?: { challenge: string; email: string; expiresAt: string; resendAfterSeconds: number };
  viewer?: {
    id?: string;
    displayName?: string;
    email?: string;
    role?: string;
    status?: "active" | "invited" | "disabled";
  };
  auth?: {
    method?: AuthMethod;
  };
  providers?: Partial<ProviderAvailability>;
  approval?: {
    status?: "pending";
    message?: string;
  };
  error?: {
    code?: string;
    message?: string;
  };
};

const ONBOARDING_STORAGE_KEY = "dchat:onboarding:v2";
const defaultProviders: ProviderAvailability = {
  local: false,
  github: false,
  google: false,
};

function isViewer(
  viewer: AuthResponse["viewer"],
): viewer is Required<Pick<NonNullable<AuthResponse["viewer"]>, "displayName" | "email">> &
  NonNullable<AuthResponse["viewer"]> {
  return Boolean(viewer?.displayName && viewer.email);
}

function getFriendlyAuthError(payload: AuthResponse, fallback: string): string {
  switch (payload.error?.code) {
    case "INVALID_CREDENTIALS":
    case "AUTH_INVALID_CREDENTIALS":
      return "Проверьте почту и пароль.";
    case "EMAIL_ALREADY_EXISTS":
    case "ACCOUNT_EXISTS":
    case "ACCOUNT_ALREADY_EXISTS":
      return "Аккаунт с такой почтой уже существует.";
    case "WEAK_PASSWORD":
      return "Используйте не менее 12 непробельных символов.";
    case "AUTH_RATE_LIMITED":
    case "RATE_LIMITED":
      return "Слишком много попыток. Подождите немного и повторите вход.";
    case "ACCOUNT_DISABLED":
      return "Доступ к аккаунту отключён администратором.";
    case "REGISTRATION_WORKSPACE_NOT_CONFIGURED":
      return "Регистрация временно закрыта. Обратитесь к администратору DChat.";
    default:
      return fallback;
  }
}

function getFriendlyOAuthError(code: string): string {
  switch (code) {
    case "OAUTH_ACCESS_DENIED":
      return "Вход через провайдера отменён.";
    case "OAUTH_FLOW_EXPIRED":
    case "OAUTH_FLOW_INVALID":
    case "OAUTH_FLOW_REPLAYED":
      return "Сессия внешнего входа истекла. Попробуйте ещё раз.";
    case "OAUTH_VERIFIED_EMAIL_REQUIRED":
      return "Провайдер не подтвердил рабочую почту аккаунта.";
    case "OAUTH_ACCOUNT_CONFLICT":
      return "Этот внешний аккаунт уже связан с другим пользователем.";
    default:
      return "Не удалось войти через внешний аккаунт. Попробуйте ещё раз.";
  }
}

function hasCompletedOnboarding(): boolean {
  try {
    return window.localStorage.getItem(ONBOARDING_STORAGE_KEY) === "complete";
  } catch {
    return false;
  }
}

function rememberCompletedOnboarding(): void {
  try {
    window.localStorage.setItem(ONBOARDING_STORAGE_KEY, "complete");
  } catch {
    // Hardened browsers may disable local storage; onboarding still completes.
  }
}

function ProviderGlyph({ provider }: { provider: "github" | "google" }) {
  if (provider === "github") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path
          fill="currentColor"
          d="M12 .9a11.2 11.2 0 0 0-3.54 21.82c.56.1.77-.24.77-.54v-2.16c-3.13.68-3.79-1.33-3.79-1.33-.51-1.3-1.25-1.65-1.25-1.65-1.02-.7.08-.69.08-.69 1.13.08 1.73 1.16 1.73 1.16 1 1.72 2.63 1.22 3.27.93.1-.73.4-1.22.71-1.5-2.5-.28-5.12-1.25-5.12-5.56 0-1.23.44-2.23 1.16-3.02-.12-.28-.5-1.43.11-2.98 0 0 .95-.3 3.08 1.15a10.7 10.7 0 0 1 5.6 0c2.14-1.45 3.08-1.15 3.08-1.15.62 1.55.23 2.7.12 2.98.72.79 1.16 1.79 1.16 3.02 0 4.32-2.63 5.27-5.13 5.55.4.35.76 1.03.76 2.08v3.09c0 .3.2.65.77.54A11.2 11.2 0 0 0 12 .9Z"
        />
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285f4"
        d="M21.56 12.25c0-.71-.06-1.4-.18-2.05H12v3.87h5.36a4.58 4.58 0 0 1-1.99 3v2.51h3.22c1.89-1.74 2.97-4.3 2.97-7.33Z"
      />
      <path
        fill="#34a853"
        d="M12 22c2.7 0 4.96-.89 6.61-2.42l-3.22-2.51c-.9.6-2.04.95-3.39.95-2.6 0-4.81-1.76-5.6-4.13H3.08v2.59A10 10 0 0 0 12 22Z"
      />
      <path
        fill="#fbbc05"
        d="M6.4 13.89A6 6 0 0 1 6.09 12c0-.66.11-1.3.31-1.89V7.52H3.08A10 10 0 0 0 2 12c0 1.61.39 3.14 1.08 4.48l3.32-2.59Z"
      />
      <path
        fill="#ea4335"
        d="M12 5.98c1.47 0 2.79.5 3.83 1.5l2.87-2.87A9.64 9.64 0 0 0 12 2a10 10 0 0 0-8.92 5.52l3.32 2.59c.79-2.37 3-4.13 5.6-4.13Z"
      />
    </svg>
  );
}

export function DChatExperience({
  platformUser,
  platformSignOutPath,
  backend = "edge",
  organizationSlug,
  registrationAvailable,
}: {
  platformUser: ViewerIdentity | null;
  platformSignOutPath: string;
  backend?: string;
  organizationSlug?: string;
  registrationAvailable?: boolean;
}) {
  const backendAdapter = useMemo(
    () =>
      createBackendAdapter(platformUser ? "edge" : backend, {
        organizationSlug,
        registrationAvailable,
      }),
    [backend, organizationSlug, platformUser, registrationAvailable],
  );
  const [auth, setAuth] = useState<AuthState>(() =>
    platformUser
      ? {
          status: "authenticated",
          viewer: platformUser,
          method: "sites",
        }
      : { status: "checking", viewer: null, method: null },
  );
  const [providers, setProviders] =
    useState<ProviderAvailability>(defaultProviders);
  const [providersReady, setProvidersReady] = useState(false);
  const [showWelcome, setShowWelcome] = useState(true);
  const secret = useRef("");
  const [recovery, setRecovery] = useState<"request" | "reset" | "invalid" | null>(null);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [verification, setVerification] = useState<AuthResponse["verification"]>(undefined);
  const [verificationCode, setVerificationCode] = useState("");
  const [emailRegistrationAvailable, setEmailRegistrationAvailable] = useState(false);
  const [resendAt, setResendAt] = useState(0);
  const [authError, setAuthError] = useState<string | null>(null);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const [pendingAccess, setPendingAccess] = useState<{
    displayName?: string;
    email?: string;
    provider?: "github" | "google";
  } | null>(null);

  const applyProviders = useCallback(
    (next: Partial<ProviderAvailability> | undefined) => {
      if (!next) return;
      setProviders((current) => ({ ...current, ...next }));
    },
    [],
  );

  useEffect(() => {
    if (!backendAdapter.recover) return;
    function openLink() {
      const hash = window.location.hash;
      if (!hash.startsWith("#reset=")) return;
      window.history.replaceState(null, "", window.location.pathname);
      secret.current = /^#reset=[\w-]{43}$/.test(hash) ? hash.slice(7) : "invalid";
      queueMicrotask(() => {
        setPassword("");
        setRecovery(secret.current === "invalid" ? "invalid" : "reset");
      });
    }
    function forget() {
      secret.current = "";
      setRecovery(null);
    }
    openLink();
    window.addEventListener("hashchange", openLink);
    window.addEventListener("pagehide", forget);
    return () => {
      window.removeEventListener("hashchange", openLink);
      window.removeEventListener("pagehide", forget);
    };
  }, [backendAdapter]);

  useEffect(() => {
    const currentUrl = new URL(window.location.href);
    const oauthError = currentUrl.searchParams.get("authError");
    const access = currentUrl.searchParams.get("access");
    const provider = currentUrl.searchParams.get("provider");
    if (access === "pending" || oauthError === "ACCOUNT_PENDING_APPROVAL") {
      queueMicrotask(() =>
        setPendingAccess({
          provider:
            provider === "github" || provider === "google"
              ? provider
              : undefined,
        }),
      );
    } else if (oauthError) {
      queueMicrotask(() => setAuthError(getFriendlyOAuthError(oauthError)));
    } else {
      return;
    }
    currentUrl.searchParams.delete("authError");
    currentUrl.searchParams.delete("access");
    currentUrl.searchParams.delete("provider");
    window.history.replaceState(
      window.history.state,
      "",
      `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`,
    );
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function resolveSession() {
      if (secret.current) return;
      if (platformUser) {
        if (hasCompletedOnboarding()) {
          setShowWelcome(false);
        }
        return;
      }

      try {
        const session = await backendAdapter.getSession();
        if (cancelled) return;
        applyProviders(session?.providers);
        if (session?.providers) setProvidersReady(true);

        if (session) {
          setAuth({
            status: "authenticated",
            viewer: session.viewer,
            method: session.method,
          });
          if (hasCompletedOnboarding()) {
            setShowWelcome(false);
          }
        } else {
          setAuth({ status: "anonymous", viewer: null, method: null });
        }
      } catch {
        if (!cancelled) {
          setAuth({ status: backendAdapter.kind === "nestjs" ? "unavailable" : "anonymous", viewer: null, method: null });
        }
      }

      try {
        const response = await backendAdapter.getProviders();
        const payload = (await response.json().catch(() => ({}))) as AuthResponse;
        if (!cancelled) {
          if (response.ok) applyProviders(payload.providers);
          if (response.ok) setEmailRegistrationAvailable(payload.emailRegistrationAvailable === true);
          setProvidersReady(true);
        }
      } catch {
        if (!cancelled) setProvidersReady(true);
      }
    }

    void resolveSession();
    return () => {
      cancelled = true;
    };
  }, [applyProviders, backendAdapter, platformUser]);

  const firstName = useMemo(() => {
    if (auth.status !== "authenticated") return "";
    return auth.viewer.displayName.trim().split(/\s+/)[0] || "коллега";
  }, [auth]);

  function completeWelcome() {
    rememberCompletedOnboarding();
    setShowWelcome(false);
  }

  async function submitCredentials(event?: FormEvent<HTMLFormElement>, resend = false) {
    event?.preventDefault();
    if (submitting) return;

    setSubmitting(true);
    setAuthError(null);
    const endpoint =
      verification && !resend ? "/api/auth/verify-email" : authMode === "register" ? "/api/auth/register" : "/api/auth/login";

    try {
      const response = authMode === "login" && !(verification && !resend)
        ? await backendAdapter.login({
            email,
            password,
            clientNonce: crypto.randomUUID(),
          })
        : verification && !resend && backendAdapter.verifyEmail
          ? await backendAdapter.verifyEmail(verification.challenge, verificationCode)
          : backendAdapter.register
            ? await backendAdapter.register({ email, displayName, password, clientNonce: crypto.randomUUID() })
            : await fetch(endpoint, {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "content-type": "application/json",
            },
            body: JSON.stringify(verification && !resend ? { challenge: verification.challenge, code: verificationCode } : {
              email,
              password,
              ...(authMode === "register" ? { displayName } : {}),
              clientNonce: crypto.randomUUID(),
            }),
          });
      const payload = (await response.json().catch(() => ({}))) as AuthResponse;

      if (response.ok && payload.verification) {
        setVerification(payload.verification);
        setVerificationCode("");
        setResendAt(Date.now() + payload.verification.resendAfterSeconds * 1000);
        return;
      }
      if (
        response.status === 202 ||
        payload.approval?.status === "pending" ||
        payload.viewer?.status === "invited"
      ) {
        setPendingAccess({
          displayName:
            payload.viewer?.displayName ?? (displayName.trim() || undefined),
          email: payload.viewer?.email ?? (email.trim() || undefined),
        });
        setPassword("");
        return;
      }
      if (payload.error?.code === "ACCOUNT_PENDING_APPROVAL") {
        setPendingAccess({ email: email.trim() || undefined });
        setPassword("");
        return;
      }
      if (backendAdapter.kind === "nestjs" && response.status >= 500) {
        setAuthError("Сервис входа временно недоступен. Повторите попытку.");
        return;
      }
      if (!response.ok || !isViewer(payload.viewer)) {
        setAuthError(
          getFriendlyAuthError(
            payload,
            authMode === "register"
              ? "Не удалось создать аккаунт."
              : "Не удалось войти в DChat.",
          ),
        );
        return;
      }

      applyProviders(payload.providers);
      setAuth({
        status: "authenticated",
        viewer: {
          id: payload.viewer.id,
          displayName: payload.viewer.displayName,
          email: payload.viewer.email,
          role: payload.viewer.role,
        },
        method: payload.auth?.method === "sites" ? "sites" : "session",
      });
      setPassword("");
      setVerification(undefined);
      rememberCompletedOnboarding();
      setShowWelcome(false);
    } catch {
      setAuthError("Сервис входа временно недоступен. Проверьте соединение.");
    } finally {
      setSubmitting(false);
    }
  }

  const stopPush = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (auth.status !== "authenticated") return;
    const stop = installPushSubscriptionResync(backendAdapter.pushRequest);
    stopPush.current = stop;
    return stop;
  }, [auth.status, backendAdapter]);

  async function signOut() {
    if (auth.status !== "authenticated") return;
    backendAdapter.stopRealtime?.();
    stopPush.current?.();
    try {
      if (backendAdapter.kind === "edge") {
        await detachPushSubscriptionForSignOut();
      } else {
        await detachPushSubscriptionForSignOut(backendAdapter.pushRequest);
      }
    } catch { /* Session revocation always takes priority. */ }
    if (auth.method === "sites") {
      window.location.assign(platformSignOutPath);
      return;
    }

    try {
      const response = await backendAdapter.logout();
      if (!response.ok) {
        throw new Error("logout rejected");
      }
      setAuth({ status: "anonymous", viewer: null, method: null });
      setShowWelcome(true);
      setAuthMode("login");
      setPassword("");
      setAuthError(null);
    } catch {
      setSessionNotice(
        "Не удалось завершить сессию. Проверьте соединение и повторите выход.",
      );
      window.setTimeout(() => setSessionNotice(null), 5_000);
    }
  }

  if (!recovery && auth.status === "authenticated" && !showWelcome) {
    return (
      <div className="dchat-experience-shell">
        <DChatShell
          currentUser={{
            name: auth.viewer.displayName,
            email: auth.viewer.email,
            role: auth.viewer.role,
          }}
          authMethod={auth.method}
          backendAdapter={backendAdapter}
          onRequestSignOut={() => void signOut()}
        />
        {sessionNotice && (
          <div className="dchat-session-notice" role="alert">
            <LockKeyhole size={16} />
            {sessionNotice}
          </div>
        )}
      </div>
    );
  }

  const isChecking = auth.status === "checking";
  const isAuthenticatedWelcome = auth.status === "authenticated";
  const googleLabel = (
    <>
      <ProviderGlyph provider="google" />
      <span>
        <strong>Google</strong>
        <small>Войти или зарегистрироваться</small>
      </span>
    </>
  );
  const githubLabel = (
    <>
      <ProviderGlyph provider="github" />
      <span>
        <strong>GitHub</strong>
        <small>Войти или зарегистрироваться</small>
      </span>
    </>
  );
  const isPendingAccess = Boolean(pendingAccess) && !isAuthenticatedWelcome;

  return (
    <main className="welcome-screen auth-premium">
      <div className="welcome-noise" aria-hidden="true" />
      <div className="welcome-orbit welcome-orbit-one" aria-hidden="true" />
      <div className="welcome-orbit welcome-orbit-two" aria-hidden="true" />

      <section
        className="welcome-art auth-showcase"
        aria-label="Добро пожаловать в DChat"
      >
        <div className="auth-showcase-glow" aria-hidden="true" />
        <div className="auth-showcase-head" aria-hidden="true">
          <span>DCHAT / БЛИЖЕ ДРУГ К ДРУГУ</span>
          <span className="auth-showcase-status">
            <i /> На связи
          </span>
        </div>
        <div className="welcome-art-copy">
          <span className="welcome-art-label">
            <i aria-hidden="true" />
            Ваш DChat
          </span>
          <h2>Всё важное — рядом.</h2>
          <p>
            Спокойный мессенджер для живого общения: переписывайтесь,
            созванивайтесь и сохраняйте важное в одном месте.
          </p>
          <div className="welcome-art-features" aria-label="Возможности DChat">
            <span>Чаты</span>
            <span>Звонки</span>
            <span>Темы</span>
          </div>
        </div>

        <div className="auth-showcase-product" aria-hidden="true">
          <div className="auth-showcase-window">
            <div className="auth-showcase-toolbar">
              <span className="auth-showcase-dots"><i /><i /><i /></span>
              <strong>DChat</strong>
              <span>•••</span>
            </div>
            <div className="auth-showcase-layout">
              <aside className="auth-showcase-list">
                <div className="auth-showcase-search">Поиск</div>
                <div className="auth-showcase-person is-active">
                  <span className="auth-avatar auth-avatar-lilac">АС</span>
                  <span><strong>Аня</strong><small>Отправила макет</small></span>
                  <i>2</i>
                </div>
                <div className="auth-showcase-person">
                  <span className="auth-avatar auth-avatar-coral">МК</span>
                  <span><strong>Команда</strong><small>Созвон в 14:00</small></span>
                </div>
                <div className="auth-showcase-person">
                  <span className="auth-avatar auth-avatar-mint">ИП</span>
                  <span><strong>Илья</strong><small>Всё готово</small></span>
                </div>
              </aside>
              <div className="auth-showcase-chat">
                <header>
                  <span className="auth-avatar auth-avatar-lilac">АС</span>
                  <span><strong>Аня Смирнова</strong><small>в сети</small></span>
                  <button type="button" tabIndex={-1}><Phone size={14} /></button>
                  <button type="button" tabIndex={-1}><Video size={14} /></button>
                </header>
                <div className="auth-showcase-topic">
                  <Pin size={12} />
                  <span><small>Тема</small><strong>Запуск нового продукта</strong></span>
                </div>
                <div className="auth-showcase-messages">
                  <time>Сегодня, 12:24</time>
                  <p>Посмотри финальную версию — теперь всё на своих местах.</p>
                  <p className="is-own">Да, именно так и представлял ✨</p>
                </div>
                <div className="auth-showcase-composer">
                  <span>Написать сообщение…</span>
                  <i><ArrowRight size={13} /></i>
                </div>
              </div>
            </div>
          </div>
          <div className="auth-showcase-call-card">
            <span className="auth-avatar auth-avatar-coral">МК</span>
            <span><small>Видеозвонок</small><strong>Миша на связи</strong></span>
            <i><Video size={15} /></i>
          </div>
          <div className="auth-showcase-message-card">
            <MessageCircle size={15} />
            <span><strong>12</strong><small>новых сообщений</small></span>
          </div>
        </div>
      </section>

      <section
        className={`welcome-dock ${
          isAuthenticatedWelcome ? "welcome-dock-compact" : ""
        }`}
      >
        <div className="welcome-brand" aria-label="DChat">
          <span className="welcome-brand-mark" aria-hidden="true" />
          <span>
            <strong>DChat</strong>
            <small>YOUR PRIVATE SPACE</small>
          </span>
        </div>

        {recovery && backendAdapter.recover ? (
          <RecoveryForm key={recovery} initial={recovery} submit={backendAdapter.recover}
            takeSecret={() => secret.current} clear={() => { secret.current = ""; }} />
        ) : auth.status === "unavailable" ? (
          <div role="alert">
            Не удалось проверить сессию. Проверьте соединение.
            <button type="button" onClick={() => window.location.reload()}>Повторить</button>
          </div>
        ) : isChecking ? (
          <div className="welcome-loading" role="status">
            <LoaderCircle size={22} className="welcome-spinner" />
            <span>Проверяем аккаунт…</span>
          </div>
        ) : verification ? (
          <div className="welcome-returning">
            <span className="welcome-kicker"><Mail size={16} />Подтверждение почты</span>
            <h1>Проверьте почту</h1>
            <p>Отправили код на {verification.email}. Он действует 15 минут.</p>
            <form className="welcome-form" onSubmit={submitCredentials}>
              <label className="welcome-field">
                <span>Код из письма</span>
                <span className="welcome-input-wrap">
                  <input aria-label="Код из письма" value={verificationCode} onChange={(event) => setVerificationCode(event.target.value.replace(/\D/g, "").slice(0, 8))} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{8}" minLength={8} maxLength={8} placeholder="00000000" required autoFocus />
                </span>
              </label>
              {authError && <p className="welcome-form-error" role="alert">{authError}</p>}
              <button className="welcome-primary" type="submit" disabled={submitting}>{submitting ? "Проверяем…" : "Подтвердить и войти"}<ArrowRight size={18} /></button>
              <button className="welcome-secondary" type="button" disabled={submitting} onClick={() => {
                if (Date.now() < resendAt) { setAuthError("Новый код можно запросить через минуту после предыдущего."); return; }
                void submitCredentials(undefined, true);
              }}>Отправить код ещё раз</button>
              <button className="welcome-secondary" type="button" disabled={submitting} onClick={() => { setVerification(undefined); setVerificationCode(""); setAuthError(null); }}>Изменить данные</button>
            </form>
          </div>
        ) : isPendingAccess ? (
          <div className="welcome-returning welcome-access-pending">
            <span className="welcome-kicker">
              <Clock3 size={15} />
              Заявка отправлена
            </span>
            <h1>Ожидаем одобрения</h1>
            <p>Администратор проверит заявку и откроет доступ к DChat. После одобрения войдите тем же способом.</p>
            {pendingAccess?.email && (
              <span className="welcome-identity">
                <Mail size={14} />
                {pendingAccess.email}
              </span>
            )}
            <button
              type="button"
              className="welcome-primary"
              onClick={() => {
                setPendingAccess(null);
                setAuthError(null);
                setAuthMode("login");
              }}
            >
              Вернуться ко входу
              <ArrowRight size={18} />
            </button>
            <small className="welcome-approval-caption">
              Новые аккаунты не получают доступ автоматически.
            </small>
          </div>
        ) : isAuthenticatedWelcome ? (
          <div className="welcome-returning">
            <span className="welcome-kicker">
              <ShieldCheck size={15} />
              Аккаунт готов
            </span>
            <h1>Добро пожаловать, {firstName}</h1>
            <p>Чаты, звонки, файлы и всё важное уже на месте.</p>
            <button
              type="button"
              className="welcome-primary"
              onClick={completeWelcome}
            >
              Открыть DChat
              <ArrowRight size={18} />
            </button>
            <span className="welcome-identity">
              <Check size={14} />
              {auth.viewer.email}
            </span>
          </div>
        ) : (
          <div className="welcome-auth">
            <div className="welcome-auth-copy">
              <span className="welcome-kicker">
                <Sparkles size={15} />
                Ваше пространство для общения
              </span>
              <h1>
                {authMode === "login" ? "С возвращением" : "Начнём общение"}
              </h1>
              <p>
                {authMode === "login"
                  ? "Войдите, чтобы продолжить разговор там, где остановились."
                  : "Создайте профиль и начните общаться в DChat."}
              </p>
            </div>

            <div className="welcome-auth-card">
              {providers.local && (
                <div
                  className="welcome-auth-tabs"
                  role="group"
                  aria-label="Режим авторизации"
                >
                  <button
                    type="button"
                    aria-pressed={authMode === "login"}
                    className={authMode === "login" ? "is-active" : ""}
                    onClick={() => {
                      setAuthMode("login");
                      setAuthError(null);
                    }}
                  >
                    Войти
                  </button>
                  <button
                    type="button"
                    aria-pressed={authMode === "register"}
                    className={authMode === "register" ? "is-active" : ""}
                    onClick={() => {
                      setAuthMode("register");
                      setAuthError(null);
                    }}
                  >
                    Создать аккаунт
                  </button>
                </div>
              )}

              <div
                className={`welcome-feedback-slot ${
                  authError ? "has-error" : ""
                }`}
                aria-live="polite"
              >
                {authError && (
                  <p className="welcome-form-error" role="alert">
                    {authError}
                  </p>
                )}
              </div>

              {providersReady && (providers.google || providers.github) && (
                <>
                  <div className="welcome-provider-grid">
                    {providers.google && backendAdapter.startGoogle ? (
                      <button type="button" className="welcome-provider" disabled={submitting}
                        onClick={async () => {
                          setSubmitting(true);
                          try {
                            await backendAdapter.startGoogle?.();
                          } catch {
                            setAuthError(getFriendlyOAuthError("OAUTH_UNAVAILABLE"));
                            setSubmitting(false);
                          }
                        }}>
                        {googleLabel}
                      </button>
                    ) : providers.google ? (
                      <a
                        className="welcome-provider"
                        href="/api/auth/oauth/google/start?returnTo=%2F"
                      >
                        {googleLabel}
                      </a>
                    ) : null}
                    {providers.github && backendAdapter.startGitHub ? (
                      <button type="button" className="welcome-provider" disabled={submitting}
                        onClick={async () => {
                          setSubmitting(true);
                          try {
                            await backendAdapter.startGitHub?.();
                          } catch {
                            setAuthError(getFriendlyOAuthError("OAUTH_UNAVAILABLE"));
                            setSubmitting(false);
                          }
                        }}>
                        {githubLabel}
                      </button>
                    ) : providers.github ? (
                      <a
                        className="welcome-provider"
                        href="/api/auth/oauth/github/start?returnTo=%2F"
                      >
                        {githubLabel}
                      </a>
                    ) : null}
                  </div>
                  {providers.local && (
                    <div className="welcome-divider">
                      <span>или по электронной почте</span>
                    </div>
                  )}
                </>
              )}

              {providers.local ? (
                <form className="welcome-form" onSubmit={submitCredentials}>
                  {authMode === "register" && !emailRegistrationAvailable && <p className="welcome-form-error" role="status">Регистрация по почте откроется после подключения отправки писем. В существующий аккаунт можно войти сейчас.</p>}
                  {authMode === "register" && (
                    <label className="welcome-field">
                      <span>Имя и фамилия</span>
                      <span className="welcome-input-wrap">
                        <UserRound size={17} />
                        <input
                          name="displayName"
                          value={displayName}
                          onChange={(event) => setDisplayName(event.target.value)}
                          autoComplete="name"
                          minLength={2}
                          maxLength={80}
                          placeholder="Алексей Смирнов"
                          required
                        />
                      </span>
                    </label>
                  )}

                  <label className="welcome-field">
                    <span>Электронная почта</span>
                    <span className="welcome-input-wrap">
                      <Mail size={17} />
                      <input
                        name="email"
                        type="email"
                        value={email}
                        onChange={(event) => setEmail(event.target.value)}
                        autoComplete="email"
                        maxLength={254}
                        placeholder="name@example.com"
                        required
                      />
                    </span>
                  </label>

                  <label className="welcome-field">
                    <span>Пароль</span>
                    <span className="welcome-input-wrap">
                      <LockKeyhole size={17} />
                      <input
                        name="password"
                        type={passwordVisible ? "text" : "password"}
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        autoComplete={
                          authMode === "register"
                            ? "new-password"
                            : "current-password"
                        }
                        minLength={authMode === "register" ? 12 : 1}
                        maxLength={128}
                        placeholder={
                          authMode === "register"
                            ? "Не менее 12 символов"
                            : "Введите пароль"
                        }
                        required
                      />
                      <button
                        type="button"
                        className="welcome-password-toggle"
                        aria-label={
                          passwordVisible ? "Скрыть пароль" : "Показать пароль"
                        }
                        onClick={() => setPasswordVisible((value) => !value)}
                      >
                        {passwordVisible ? (
                          <EyeOff size={17} />
                        ) : (
                          <Eye size={17} />
                        )}
                      </button>
                    </span>
                  </label>

                  <button
                    type="submit"
                    className="welcome-primary"
                    disabled={submitting || (authMode === "register" && !emailRegistrationAvailable)}
                  >
                    {submitting ? (
                      <>
                        <LoaderCircle size={18} className="welcome-spinner" />
                        Проверяем…
                      </>
                    ) : (
                      <>
                        {authMode === "register"
                          ? "Создать аккаунт"
                          : "Продолжить в DChat"}
                        <ArrowRight size={18} />
                      </>
                    )}
                  </button>
                  {authMode === "login" && backendAdapter.recover && (
                    <button className="welcome-secondary" type="button" disabled={submitting}
                      onClick={() => { setPassword(""); setRecovery("request"); }}>Забыли пароль?</button>
                  )}
                </form>
              ) : !providersReady ? (
                <div className="welcome-provider-loading" role="status">
                  <LoaderCircle size={18} className="welcome-spinner" />
                  Загружаем способы входа…
                </div>
              ) : !providers.github && !providers.google ? (
                <div className="welcome-auth-unavailable" role="status">
                  <LockKeyhole size={20} />
                  <span>
                    <strong>Вход ещё не настроен</strong>
                    <small>
                      Обратитесь к администратору DChat.
                    </small>
                  </span>
                </div>
              ) : null}

              <p className="welcome-security-note">
                <ShieldCheck size={14} />
                Безопасный вход и защищённая сессия.
              </p>
            </div>
          </div>
        )}
      </section>
    </main>
  );
}
