"use client";

import {
  ArrowRight,
  Check,
  Eye,
  EyeOff,
  KeyRound,
  LoaderCircle,
  LockKeyhole,
  ShieldCheck,
  Sparkles,
  UserRound,
} from "lucide-react";
import Link from "next/link";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { createBackendAdapter, type BackendAdapterOptions } from "../backend";
import styles from "./invite.module.css";

type InviteScreen =
  | "resolving"
  | "ready"
  | "submitting"
  | "success"
  | "invalid"
  | "existing"
  | "unavailable";

type ProviderAvailability = {
  google: boolean;
};

type SignedInViewer = {
  id: string;
  displayName: string;
  email: string;
};

type InviteResponse = {
  viewer?: {
    displayName?: string;
    email?: string;
  };
  error?: {
    code?: string;
    message?: string;
  };
};

const invitationTokenPattern = /^[A-Za-z0-9_-]{43}$/u;

export function InviteOnboarding({ backend, organizationSlug }: BackendAdapterOptions & { backend?: string }) {
  const [adapter] = useState(() => createBackendAdapter(backend, { organizationSlug }));
  const [screen, setScreen] = useState<InviteScreen>("resolving");
  const [invitationToken, setInvitationToken] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewerName, setViewerName] = useState("");
  const [providers, setProviders] = useState<ProviderAvailability>({
    google: false,
  });
  const [signedInViewer, setSignedInViewer] =
    useState<SignedInViewer | null>(null);
  const fragmentTokenRef = useRef<string | null | undefined>(undefined);
  const clientNonceRef = useRef<string>("");

  useEffect(() => {
    if (fragmentTokenRef.current === undefined) {
      const fragment = window.location.hash.startsWith("#")
        ? window.location.hash.slice(1)
        : "";
      const fragmentParams = new URLSearchParams(fragment);
      const candidates = fragmentParams.getAll("token");
      const candidate = candidates.length === 1 ? candidates[0] : null;
      fragmentTokenRef.current =
        candidate && invitationTokenPattern.test(candidate) ? candidate : null;
    }
    const candidate = fragmentTokenRef.current;

    // The invitation is a bearer secret. Replace the current history entry
    // before any interaction so it cannot leak through copied URLs or referrers.
    window.history.replaceState(
      window.history.state,
      "",
      window.location.pathname,
    );
    clientNonceRef.current = crypto.randomUUID();

    let disposed = false;
    const controller = new AbortController();
    queueMicrotask(() => {
      if (disposed) return;
      if (candidate) {
        setInvitationToken(candidate);
        setScreen("ready");
      } else {
        setScreen("invalid");
      }
    });

    if (adapter.kind === "nestjs") {
      void adapter.getSession().then((session) => {
        if (!disposed && session?.viewer.id) {
          const { id, displayName, email } = session.viewer;
          setSignedInViewer({ id, displayName, email });
        }
      }).catch(() => {
        if (!disposed) setError("Не удалось проверить текущий аккаунт.");
      });
      return () => { disposed = true; };
    }
    void fetch("/api/auth/providers", {
      cache: "no-store",
      credentials: "same-origin",
      referrerPolicy: "no-referrer",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) return;
        const payload = (await response.json()) as {
          providers?: Partial<ProviderAvailability>;
        };
        setProviders({ google: payload.providers?.google === true });
      })
      .catch(() => {
        // External sign-in is optional; local invitation onboarding remains usable.
      });
    void fetch("/api/auth/me", {
      cache: "no-store",
      credentials: "same-origin",
      referrerPolicy: "no-referrer",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) return;
        const payload = (await response.json()) as {
          viewer?: Partial<SignedInViewer>;
        };
        if (
          payload.viewer?.id &&
          payload.viewer.displayName &&
          payload.viewer.email
        ) {
          setSignedInViewer({
            id: payload.viewer.id,
            displayName: payload.viewer.displayName,
            email: payload.viewer.email,
          });
        }
      })
      .catch(() => {
        // Anonymous onboarding is the expected path for a new invited user.
      });

    return () => {
      disposed = true;
      controller.abort();
      clientNonceRef.current = "";
    };
  }, [adapter]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    const normalizedName = displayName.trim();
    if (normalizedName.length < 2) {
      setError("Укажите имя длиной не менее двух символов.");
      return;
    }
    if (password.length < 12 || password.trim().length < 12) {
      setError("Пароль должен содержать не менее 12 непробельных символов.");
      return;
    }
    if (!invitationToken || !clientNonceRef.current) {
      setScreen("invalid");
      return;
    }

    await sendAcceptance("local", {
      displayName: normalizedName,
      password,
    });
  }

  async function acceptAsCurrentAccount() {
    setError(null);
    if (!signedInViewer) {
      setError("Сначала войдите в существующий аккаунт DChat.");
      return;
    }
    await sendAcceptance("existing");
  }

  async function sendAcceptance(
    mode: "local" | "existing",
    credentials?: { displayName: string; password: string },
  ) {
    if (!invitationToken || !clientNonceRef.current) {
      setScreen("invalid");
      return;
    }

    setScreen("submitting");
    try {
      const response = adapter.acceptInvitation
        ? await adapter.acceptInvitation({ token: invitationToken, mode, ...credentials, clientNonce: clientNonceRef.current })
        : await fetch("/api/invitations/accept", {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        referrerPolicy: "no-referrer",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          token: invitationToken,
          mode,
          ...(credentials ?? {}),
          clientNonce: clientNonceRef.current,
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as InviteResponse;

      if (response.ok && payload.viewer?.displayName) {
        setViewerName(payload.viewer.displayName);
        setInvitationToken(null);
        fragmentTokenRef.current = null;
        setPassword("");
        clientNonceRef.current = "";
        setScreen("success");
        return;
      }

      const code = payload.error?.code;
      if (code === "FEATURE_DISABLED") {
        setError("Приглашения клиентов отключены администратором. Повторите после включения.");
        setScreen("ready");
        return;
      }
      if (
        mode === "existing" &&
        (code === "INVITATION_ACCOUNT_EXISTS" ||
          code === "INVITATION_ACCOUNT_MISMATCH" ||
          code === "AUTH_REQUIRED")
      ) {
        setError("Текущий аккаунт не соответствует этому приглашению.");
        setScreen("ready");
        return;
      }
      if (
        code === "INVITATION_ACCOUNT_EXISTS" ||
        code === "ACCOUNT_EXISTS" ||
        code === "ACCOUNT_DISABLED"
      ) {
        setInvitationToken(null);
        fragmentTokenRef.current = null;
        setPassword("");
        clientNonceRef.current = "";
        setScreen("existing");
        return;
      }
      if (
        code === "INVITATION_NOT_FOUND" ||
        code === "INVITATION_NOT_PENDING" ||
        code === "INVITATION_EXPIRED" ||
        code === "INVITATION_TARGET_UNAVAILABLE" ||
        code === "INVITATION_UNAVAILABLE" ||
        code === "CONTOUR_MISMATCH" ||
        code === "TENANT_SUSPENDED"
      ) {
        setInvitationToken(null);
        fragmentTokenRef.current = null;
        setPassword("");
        clientNonceRef.current = "";
        setScreen("unavailable");
        return;
      }

      setError(friendlyError(code));
      setScreen("ready");
    } catch {
      setError("DChat временно недоступен. Проверьте соединение и повторите.");
      setScreen("ready");
    }
  }

  return (
    <main className={styles.viewport}>
      <div className={styles.mesh} aria-hidden="true" />
      <div className={styles.auroraOne} aria-hidden="true" />
      <div className={styles.auroraTwo} aria-hidden="true" />

      <header className={styles.brand}>
        <span className={styles.brandMark}>D</span>
        <span>
          <strong>DChat</strong>
          <small>мессенджер</small>
        </span>
        <span className={styles.secureBadge}>
          <ShieldCheck size={14} />
          Вход в DChat
        </span>
      </header>

      <section className={styles.card}>
        <div className={styles.visual}>
          <div className={styles.visualCopy}>
            <span className={styles.eyebrow}>
              <Sparkles size={14} />
              Личный канал подключения
            </span>
            <h1>Один шаг до вашей команды</h1>
            <p>
              Создайте данные для входа. DChat подключит вас к рабочему
              пространству, указанному администратором.
            </p>
          </div>

          <div className={styles.constellation} aria-hidden="true">
            <span className={`${styles.orbit} ${styles.orbitOuter}`} />
            <span className={`${styles.orbit} ${styles.orbitInner}`} />
            <span className={`${styles.node} ${styles.nodeTeam}`}>
              <span>Команда</span>
            </span>
            <span className={`${styles.node} ${styles.nodeClient}`}>
              <span>Пользователь</span>
            </span>
            <span className={styles.core}>
              <span>D</span>
              <i />
            </span>
            <span className={`${styles.particle} ${styles.particleOne}`} />
            <span className={`${styles.particle} ${styles.particleTwo}`} />
            <span className={`${styles.particle} ${styles.particleThree}`} />
          </div>

          <div className={styles.trustRow}>
            <span>
              <LockKeyhole size={15} />
              Подключение к DChat
            </span>
            <span>
              <KeyRound size={15} />
              Одноразовая ссылка
            </span>
          </div>
        </div>

        <div className={styles.panel}>
          {screen === "resolving" ? (
            <StateView
              icon={<LoaderCircle className={styles.spinner} size={26} />}
              title="Проверяем приглашение"
              copy="Подготавливаем подключение к DChat."
            />
          ) : null}

          {screen === "ready" || screen === "submitting" ? (
            <>
              <div className={styles.panelHeading}>
                <span className={styles.step}>01 / ПРОФИЛЬ</span>
                <h2>Представьтесь команде</h2>
                <p>Эти данные используются только для вашего аккаунта DChat.</p>
              </div>

              {signedInViewer ? (
                <div className={styles.currentAccount}>
                  <span className={styles.currentAvatar}>
                    {initials(signedInViewer.displayName)}
                  </span>
                  <span>
                    <small>Вы уже вошли</small>
                    <strong>{signedInViewer.displayName}</strong>
                    <em>{signedInViewer.email}</em>
                  </span>
                  <button
                    disabled={screen === "submitting"}
                    onClick={() => void acceptAsCurrentAccount()}
                    type="button"
                  >
                    Принять
                    <ArrowRight size={15} />
                  </button>
                </div>
              ) : null}

              {signedInViewer ? (
                <div className={styles.formDivider}>
                  <span>или создать новый профиль</span>
                </div>
              ) : null}

              <form className={styles.form} onSubmit={submit}>
                <label className={styles.field}>
                  <span>Отображаемое имя</span>
                  <span className={styles.inputShell}>
                    <UserRound size={18} />
                    <input
                      autoComplete="name"
                      autoFocus
                      disabled={screen === "submitting"}
                      maxLength={80}
                      minLength={2}
                      onChange={(event) => setDisplayName(event.target.value)}
                      placeholder="Например, Артём Петров"
                      required
                      value={displayName}
                    />
                  </span>
                </label>

                <label className={styles.field}>
                  <span>Новый пароль</span>
                  <span className={styles.inputShell}>
                    <LockKeyhole size={18} />
                    <input
                      autoComplete="new-password"
                      disabled={screen === "submitting"}
                      maxLength={128}
                      minLength={12}
                      onChange={(event) => setPassword(event.target.value)}
                      placeholder="Минимум 12 символов"
                      required
                      type={passwordVisible ? "text" : "password"}
                      value={password}
                    />
                    <button
                      aria-label={
                        passwordVisible ? "Скрыть пароль" : "Показать пароль"
                      }
                      className={styles.reveal}
                      disabled={screen === "submitting"}
                      onClick={() => setPasswordVisible((current) => !current)}
                      type="button"
                    >
                      {passwordVisible ? <EyeOff size={17} /> : <Eye size={17} />}
                    </button>
                  </span>
                  <small>12–128 символов; используйте уникальную фразу.</small>
                </label>

                {error ? (
                  <p className={styles.error} role="alert">
                    {error}
                  </p>
                ) : null}

                <button
                  className={styles.primary}
                  disabled={screen === "submitting"}
                  type="submit"
                >
                  {screen === "submitting" ? (
                    <>
                      <LoaderCircle className={styles.spinner} size={18} />
                      Создаём рабочий профиль
                    </>
                  ) : (
                    <>
                      Принять приглашение
                      <ArrowRight size={18} />
                    </>
                  )}
                </button>
              </form>

              <p className={styles.privacyNote}>
                <ShieldCheck size={15} />
                Секрет приглашения удалён из адресной строки и не сохраняется в
                браузере.
              </p>
            </>
          ) : null}

          {screen === "success" ? (
            <StateView
              accent="success"
              icon={<Check size={27} />}
              title={`Добро пожаловать${viewerName ? `, ${viewerName}` : ""}`}
              copy="Профиль активирован, сессия создана на этом устройстве."
            >
              <Link className={styles.primary} href="/">
                Открыть DChat
                <ArrowRight size={18} />
              </Link>
            </StateView>
          ) : null}

          {screen === "invalid" ? (
            <StateView
              icon={<KeyRound size={26} />}
              title="Нужна исходная ссылка"
              copy="Откройте приглашение целиком из письма или сообщения администратора. Код не вводится вручную."
            >
              <Link className={styles.secondary} href="/">
                На страницу входа
              </Link>
            </StateView>
          ) : null}

          {screen === "unavailable" ? (
            <StateView
              icon={<LockKeyhole size={26} />}
              title="Приглашение недоступно"
              copy="Оно могло истечь, быть отозвано или уже использовано. Попросите администратора выпустить новое."
            >
              <Link className={styles.secondary} href="/">
                На страницу входа
              </Link>
            </StateView>
          ) : null}

          {screen === "existing" ? (
            <StateView
              icon={<UserRound size={26} />}
              title="Аккаунт уже существует"
              copy="Приглашение не меняет и не активирует существующий профиль. Войдите, затем снова откройте исходную ссылку и подтвердите подключение текущим аккаунтом."
            >
              <div className={styles.existingActions}>
                <Link className={styles.primary} href="/">
                  Обычный вход
                  <ArrowRight size={18} />
                </Link>
                {providers.google ? (
                  <a
                    className={styles.google}
                    href="/api/auth/oauth/google/start?returnTo=%2F"
                    referrerPolicy="no-referrer"
                  >
                    <span aria-hidden="true">G</span>
                    Войти через Google
                  </a>
                ) : null}
              </div>
            </StateView>
          ) : null}
        </div>
      </section>

      <footer className={styles.footer}>
        <span>© 2026 DChat</span>
        <span>DChat · деловое общение и контроль доступа</span>
      </footer>
    </main>
  );
}

function StateView({
  accent,
  children,
  copy,
  icon,
  title,
}: {
  accent?: "success";
  children?: ReactNode;
  copy: string;
  icon: ReactNode;
  title: string;
}) {
  return (
    <div className={styles.stateView}>
      <span
        className={`${styles.stateIcon} ${
          accent === "success" ? styles.stateIconSuccess : ""
        }`}
      >
        {icon}
      </span>
      <span className={styles.step}>
        {accent === "success" ? "ДОСТУП ПОДТВЕРЖДЁН" : "DCHAT ACCESS"}
      </span>
      <h2>{title}</h2>
      <p>{copy}</p>
      {children}
    </div>
  );
}

function initials(value: string): string {
  return (
    value
      .trim()
      .split(/\s+/u)
      .slice(0, 2)
      .map((part) => part[0]?.toLocaleUpperCase("ru-RU") ?? "")
      .join("") || "D"
  );
}

function friendlyError(code: string | undefined): string {
  switch (code) {
    case "WEAK_PASSWORD":
      return "Пароль должен содержать не менее 12 непробельных символов.";
    case "INVALID_DISPLAY_NAME":
      return "Имя содержит неподдерживаемые символы.";
    case "AUTH_RATE_LIMITED":
      return "Слишком много попыток. Подождите немного и повторите.";
    case "AUTH_NOT_CONFIGURED":
      return "Авторизация на этом стенде ещё не настроена.";
    case "IDEMPOTENCY_KEY_REUSED":
      return "Обновите страницу и снова откройте исходную ссылку.";
    default:
      return "Не удалось принять приглашение. Повторите попытку.";
  }
}
