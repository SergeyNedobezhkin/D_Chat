"use client";

import { Component, Fragment, type ReactNode } from "react";

const DCHAT_UI_STORAGE_KEYS = [
  "dchat.ui.left-panel",
  "dchat.ui.right-panel",
  "dchat.stickers.recent",
] as const;

type AppErrorBoundaryProps = {
  children: ReactNode;
};

type AppErrorBoundaryState = {
  failed: boolean;
  recoveryAttempt: number;
  recovering: boolean;
};

/**
 * Keeps a rare client render failure from turning the desktop app into an
 * inescapable white page. Recovery only resets disposable UI state and PWA
 * assets; authentication cookies and server-side conversations are untouched.
 */
export class AppErrorBoundary extends Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  state: AppErrorBoundaryState = {
    failed: false,
    recoveryAttempt: 0,
    recovering: false,
  };

  static getDerivedStateFromError(): Partial<AppErrorBoundaryState> {
    return { failed: true };
  }

  componentDidMount() {
    const currentUrl = new URL(window.location.href);
    if (!currentUrl.searchParams.has("recovery")) return;

    currentUrl.searchParams.delete("recovery");
    window.history.replaceState(
      window.history.state,
      "",
      `${currentUrl.pathname}${currentUrl.search}${currentUrl.hash}`,
    );
  }

  private retry = () => {
    this.setState((current) => ({
      failed: false,
      recoveryAttempt: current.recoveryAttempt + 1,
      recovering: false,
    }));
  };

  private recoverWebApp = async () => {
    this.setState({ recovering: true });

    try {
      for (const key of DCHAT_UI_STORAGE_KEYS) {
        window.localStorage.removeItem(key);
      }
    } catch {
      // Storage may be blocked; cache and service-worker recovery still works.
    }

    const cleanupTasks: Array<Promise<unknown>> = [];

    if ("caches" in window) {
      cleanupTasks.push(
        window.caches.keys().then((names) =>
          Promise.all(
            names
              .filter((name) => name.startsWith("dchat-pwa-"))
              .map((name) => window.caches.delete(name)),
          ),
        ),
      );
    }

    if ("serviceWorker" in navigator) {
      cleanupTasks.push(
        navigator.serviceWorker.getRegistrations().then((registrations) =>
          Promise.all(
            registrations
              .filter((registration) =>
                registration.scope.startsWith(window.location.origin),
              )
              .map((registration) => registration.update()),
          ),
        ),
      );
    }

    await Promise.allSettled(cleanupTasks);

    const recoveryUrl = new URL(window.location.href);
    recoveryUrl.searchParams.set("recovery", Date.now().toString(36));
    window.location.replace(recoveryUrl.toString());
  };

  render() {
    if (!this.state.failed) {
      return (
        <Fragment key={this.state.recoveryAttempt}>
          {this.props.children}
        </Fragment>
      );
    }

    return (
      <main className="app-recovery" role="alert">
        <section className="app-recovery-card">
          <span className="app-recovery-mark" aria-hidden="true">
            D
          </span>
          <span className="app-recovery-kicker">DChat остаётся на связи</span>
          <h1>Не удалось открыть веб-версию</h1>
          <p>
            Интерфейс столкнулся с ошибкой. Сначала попробуйте открыть его ещё
            раз, а если экран снова пропадёт — восстановите локальные файлы
            приложения.
          </p>
          <div className="app-recovery-actions">
            <button type="button" onClick={this.retry}>
              Попробовать снова
            </button>
            <button
              type="button"
              className="app-recovery-primary"
              disabled={this.state.recovering}
              onClick={() => void this.recoverWebApp()}
            >
              {this.state.recovering
                ? "Восстанавливаем…"
                : "Восстановить веб-версию"}
            </button>
          </div>
          <small>
            Аккаунт, сообщения, файлы и подписка на уведомления не удаляются.
          </small>
        </section>
      </main>
    );
  }
}
