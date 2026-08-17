"use client";

import { PWA_PUSH_SUBSCRIPTION_CHANGED_EVENT } from "./pwa-register";

export type NotificationCapability =
  | "unsupported"
  | "insecure"
  | "default"
  | "denied"
  | "granted";

export function getNotificationCapability(): NotificationCapability {
  if (
    typeof window === "undefined" ||
    !("Notification" in window) ||
    !("serviceWorker" in navigator) ||
    !("PushManager" in window)
  ) {
    return "unsupported";
  }
  if (!window.isSecureContext) return "insecure";
  return Notification.permission;
}

/**
 * Call only from a click/tap/keyboard activation handler. Nothing in this
 * module requests notification permission during load, mount or resync.
 */
export async function requestNotificationPermissionFromUserGesture(): Promise<
  NotificationPermission
> {
  const capability = getNotificationCapability();
  if (capability === "unsupported" || capability === "insecure") {
    throw new Error("Notifications are unavailable in this browser context.");
  }
  if (navigator.userActivation && !navigator.userActivation.isActive) {
    throw new Error(
      "Notification permission must be requested from a user gesture.",
    );
  }
  return Notification.requestPermission();
}

export async function subscribeToPushNotifications(
  vapidPublicKey: string,
): Promise<PushSubscription> {
  if (getNotificationCapability() !== "granted") {
    throw new Error("Notification permission must be granted first.");
  }
  const registration = await navigator.serviceWorker.ready;
  const applicationServerKey = base64UrlToUint8Array(vapidPublicKey);
  const existing = await registration.pushManager.getSubscription();
  let subscription =
    existing ??
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey,
    }));
  const upsertResult = await upsertPushSubscription(subscription);
  if (upsertResult === "ownership-conflict") {
    if (!(await subscription.unsubscribe())) {
      throw new Error("The previous push subscription could not be replaced.");
    }
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey,
    });
    if ((await upsertPushSubscription(subscription)) !== "saved") {
      throw new Error("The fresh push subscription is already registered.");
    }
  }
  return subscription;
}

export async function unsubscribeFromPushNotifications(): Promise<boolean> {
  if (
    typeof window === "undefined" ||
    !("serviceWorker" in navigator) ||
    !("PushManager" in window)
  ) {
    return false;
  }
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  if (!subscription) return false;

  const [serverRemoval, browserRemoval] = await Promise.allSettled([
    removeServerPushSubscription(subscription.endpoint),
    subscription.unsubscribe(),
  ]);
  if (
    serverRemoval.status === "rejected" ||
    browserRemoval.status === "rejected" ||
    !browserRemoval.value
  ) {
    throw new Error("The server could not remove the push subscription.");
  }
  return true;
}

/**
 * Best-effort privacy cleanup for logout. The authenticated server mapping is
 * removed before the caller revokes the session; browser cleanup is attempted
 * even when the server request fails. Every wait is bounded so sign-out cannot
 * be held hostage by a stuck service worker or push service.
 */
export async function detachPushSubscriptionForSignOut(): Promise<void> {
  if (
    typeof window === "undefined" ||
    !("serviceWorker" in navigator) ||
    !("PushManager" in window)
  ) {
    return;
  }

  const registration = await settleWithin(
    navigator.serviceWorker.getRegistration(),
    500,
    undefined,
  );
  const subscription = registration
    ? await settleWithin(
        registration.pushManager.getSubscription(),
        500,
        null,
      )
    : null;
  if (!subscription) return;

  await removeServerPushSubscription(subscription.endpoint, {
    keepalive: true,
    signal: createClientTimeoutSignal(1_200),
  }).catch(() => undefined);
  await settleWithin(
    subscription.unsubscribe().catch(() => false),
    300,
    false,
  );
}

/** Resyncs an already-authorized browser without prompting for permission. */
export async function resyncPushSubscription(
  vapidPublicKey: string,
): Promise<PushSubscription | null> {
  if (getNotificationCapability() !== "granted") return null;
  return subscribeToPushNotifications(vapidPublicKey);
}

export function installPushSubscriptionResync(
  vapidPublicKey: string,
  onError?: (error: unknown) => void,
): () => void {
  if (typeof window === "undefined") return () => undefined;
  const resync = () => {
    void resyncPushSubscription(vapidPublicKey).catch((error) => {
      onError?.(error);
    });
  };
  resync();
  window.addEventListener(PWA_PUSH_SUBSCRIPTION_CHANGED_EVENT, resync);
  window.addEventListener("online", resync);
  return () => {
    window.removeEventListener(PWA_PUSH_SUBSCRIPTION_CHANGED_EVENT, resync);
    window.removeEventListener("online", resync);
  };
}

export function base64UrlToUint8Array(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+$/u.test(value)) {
    throw new Error("The VAPID public key is invalid.");
  }
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(value.replace(/-/gu, "+").replace(/_/gu, "/") + padding);
  const output = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) {
    output[index] = binary.charCodeAt(index);
  }
  if (output.byteLength !== 65 || output[0] !== 0x04) {
    throw new Error("The VAPID public key must be an uncompressed P-256 key.");
  }
  return output;
}

async function upsertPushSubscription(
  subscription: PushSubscription,
): Promise<"saved" | "ownership-conflict"> {
  const response = await fetch("/api/notifications/subscriptions", {
    method: "POST",
    cache: "no-store",
    credentials: "same-origin",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
    },
    body: JSON.stringify(subscription.toJSON()),
  });
  if (response.status === 409) {
    const payload = await response.json().catch(() => null);
    if (readApiErrorCode(payload) === "PUSH_SUBSCRIPTION_ALREADY_REGISTERED") {
      return "ownership-conflict";
    }
  }
  if (!response.ok) {
    throw new Error("The server could not save the push subscription.");
  }
  return "saved";
}

async function removeServerPushSubscription(
  endpoint: string,
  options: { keepalive?: boolean; signal?: AbortSignal } = {},
): Promise<void> {
  const response = await fetch("/api/notifications/subscriptions", {
    method: "DELETE",
    cache: "no-store",
    credentials: "same-origin",
    keepalive: options.keepalive,
    signal: options.signal,
    headers: {
      accept: "application/json",
      "content-type": "application/json",
    },
    body: JSON.stringify({ endpoint }),
  });
  if (!response.ok) {
    throw new Error("The server could not remove the push subscription.");
  }
}

async function settleWithin<T>(
  promise: Promise<T>,
  timeoutMs: number,
  fallback: T,
): Promise<T> {
  return Promise.race([
    promise.catch(() => fallback),
    new Promise<T>((resolve) => {
      window.setTimeout(() => resolve(fallback), timeoutMs);
    }),
  ]);
}

function createClientTimeoutSignal(timeoutMs: number): AbortSignal {
  if (typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(timeoutMs);
  }
  const controller = new AbortController();
  window.setTimeout(() => controller.abort(), timeoutMs);
  return controller.signal;
}

function readApiErrorCode(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const error = (value as Record<string, unknown>).error;
  if (!error || typeof error !== "object" || Array.isArray(error)) return null;
  const code = (error as Record<string, unknown>).code;
  return typeof code === "string" ? code : null;
}
