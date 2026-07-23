"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export const PWA_UPDATE_AVAILABLE_EVENT = "dchat:pwa-update-available";
export const PWA_PUSH_SUBSCRIPTION_CHANGED_EVENT =
  "dchat:pwa-push-subscription-changed";

type UpdateEventDetail = {
  registration: ServiceWorkerRegistration;
};

const UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;

function canUseServiceWorker() {
  if (!("serviceWorker" in navigator)) {
    return false;
  }

  if (window.isSecureContext) {
    return true;
  }

  return ["localhost", "127.0.0.1", "[::1]"].includes(
    window.location.hostname,
  );
}

export function PwaRegister() {
  const [updateRegistration, setUpdateRegistration] =
    useState<ServiceWorkerRegistration | null>(null);
  const [isActivating, setIsActivating] = useState(false);
  const reloadRequested = useRef(false);
  const reloadStarted = useRef(false);

  const announceUpdate = useCallback(
    (registration: ServiceWorkerRegistration) => {
      setUpdateRegistration(registration);
      window.dispatchEvent(
        new CustomEvent<UpdateEventDetail>(PWA_UPDATE_AVAILABLE_EVENT, {
          detail: { registration },
        }),
      );
    },
    [],
  );

  useEffect(() => {
    if (
      process.env.NODE_ENV !== "production" ||
      !canUseServiceWorker()
    ) {
      return;
    }

    let disposed = false;
    let registration: ServiceWorkerRegistration | undefined;
    let lastUpdateCheck = 0;

    const checkForUpdate = () => {
      if (
        disposed ||
        !registration ||
        !navigator.onLine ||
        Date.now() - lastUpdateCheck < UPDATE_CHECK_INTERVAL_MS
      ) {
        return;
      }

      lastUpdateCheck = Date.now();
      void registration.update().catch(() => {
        // Being offline or behind a captive portal is not an app error.
      });
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        checkForUpdate();
      }
    };

    const handleControllerChange = () => {
      if (reloadRequested.current && !reloadStarted.current) {
        reloadStarted.current = true;
        window.location.reload();
      }
    };

    const handleServiceWorkerMessage = (event: MessageEvent) => {
      if (event.data?.type === "PUSH_SUBSCRIPTION_CHANGED") {
        window.dispatchEvent(
          new CustomEvent(PWA_PUSH_SUBSCRIPTION_CHANGED_EVENT),
        );
      }
    };

    const register = async () => {
      try {
        registration = await navigator.serviceWorker.register("/sw.js", {
          scope: "/",
          updateViaCache: "none",
        });

        if (disposed) {
          return;
        }

        lastUpdateCheck = Date.now();

        if (registration.waiting && navigator.serviceWorker.controller) {
          announceUpdate(registration);
        }

        registration.addEventListener("updatefound", () => {
          const worker = registration?.installing;

          worker?.addEventListener("statechange", () => {
            if (
              !disposed &&
              worker.state === "installed" &&
              navigator.serviceWorker.controller &&
              registration
            ) {
              announceUpdate(registration);
            }
          });
        });

        window.addEventListener("online", checkForUpdate);
        document.addEventListener("visibilitychange", handleVisibilityChange);
      } catch {
        // The application remains fully usable when SW registration is blocked.
      }
    };

    navigator.serviceWorker.addEventListener(
      "controllerchange",
      handleControllerChange,
    );
    navigator.serviceWorker.addEventListener(
      "message",
      handleServiceWorkerMessage,
    );

    if (document.readyState === "complete") {
      void register();
    } else {
      window.addEventListener("load", register, { once: true });
    }

    return () => {
      disposed = true;
      window.removeEventListener("load", register);
      window.removeEventListener("online", checkForUpdate);
      document.removeEventListener(
        "visibilitychange",
        handleVisibilityChange,
      );
      navigator.serviceWorker.removeEventListener(
        "controllerchange",
        handleControllerChange,
      );
      navigator.serviceWorker.removeEventListener(
        "message",
        handleServiceWorkerMessage,
      );
    };
  }, [announceUpdate]);

  const activateUpdate = () => {
    const waitingWorker = updateRegistration?.waiting;

    if (!waitingWorker) {
      setUpdateRegistration(null);
      return;
    }

    reloadRequested.current = true;
    setIsActivating(true);
    waitingWorker.postMessage({ type: "SKIP_WAITING" });
  };

  if (!updateRegistration) {
    return null;
  }

  return (
    <aside
      aria-live="polite"
      data-pwa-update
      role="status"
      style={{
        alignItems: "center",
        background: "#0D1929",
        border: "1px solid rgba(118, 135, 255, 0.35)",
        borderRadius: "14px",
        bottom: "max(16px, env(safe-area-inset-bottom))",
        boxShadow: "0 16px 48px rgba(0, 0, 0, 0.28)",
        color: "#F5FAFF",
        display: "flex",
        fontFamily: "inherit",
        gap: "12px",
        left: "max(16px, env(safe-area-inset-left))",
        maxWidth: "calc(100vw - 32px)",
        padding: "12px 14px",
        position: "fixed",
        zIndex: 2147483647,
      }}
    >
      <span style={{ fontSize: "14px", lineHeight: 1.4 }}>
        Доступна новая версия D_Chat
      </span>
      <button
        disabled={isActivating}
        onClick={activateUpdate}
        style={{
          background: "#7687FF",
          border: 0,
          borderRadius: "9px",
          color: "#FFFFFF",
          cursor: isActivating ? "wait" : "pointer",
          font: "600 13px/1 inherit",
          minHeight: "36px",
          opacity: isActivating ? 0.7 : 1,
          padding: "0 13px",
          whiteSpace: "nowrap",
        }}
        type="button"
      >
        {isActivating ? "Обновляем…" : "Обновить"}
      </button>
      <button
        aria-label="Напомнить об обновлении позже"
        disabled={isActivating}
        onClick={() => setUpdateRegistration(null)}
        style={{
          alignItems: "center",
          background: "transparent",
          border: 0,
          color: "#B9D8EF",
          cursor: "pointer",
          display: "inline-flex",
          font: "20px/1 inherit",
          height: "36px",
          justifyContent: "center",
          padding: 0,
          width: "28px",
        }}
        type="button"
      >
        ×
      </button>
    </aside>
  );
}
