import { createECDH, ECDH } from "node:crypto";
import type {
  Chat,
  User,
  Message,
  GlobalNotificationPreference,
  ChatMember,
  ConversationNotificationPreference,
} from "@prisma/client";
import {
  normalizePushEndpoint,
  normalizeWebPushSubscription,
  resolveVapidConfig,
  type WebPushEnvironment,
  type SafePushNotificationInput,
} from "./web-push";

export function configuration(env: WebPushEnvironment) {
  try {
    const { publicKey, privateKey } = resolveVapidConfig(env);
    const key = createECDH("prime256v1");
    key.setPrivateKey(Buffer.from(privateKey, "base64url"));
    if (
      key.getPublicKey().toString("base64url") === publicKey &&
      privateKey === env.DCHAT_VAPID_PRIVATE_KEY &&
      publicKey === env.DCHAT_VAPID_PUBLIC_KEY
    )
      return { configured: true, publicKey };
  } catch {
    /* Do not include configuration values in errors. */
  }
  return { configured: false, publicKey: null };
}

export function endpointOf(value: unknown) {
  const endpoint = normalizePushEndpoint(value);
  const host = new URL(endpoint).hostname;
  if (
    typeof value !== "string" ||
    !/^https:\/\/[^/@?#]+(?:[/?]|$)/i.test(value) ||
    /[\s#\\]/u.test(value) ||
    endpoint.length > 2048 ||
    host.length > 253 ||
    !host.includes(".") ||
    host
      .split(".")
      .some((part) => !/^(?!-)[a-z0-9-]{1,63}(?<!-)$/.test(part)) ||
    /\.(?:arpa|corp|onion|localdomain|private|intranet|alt)$/.test(host)
  )
    throw Error("endpoint");
  return endpoint;
}

export function parseDevice(input: unknown) {
  if (
    !input ||
    typeof input !== "object" ||
    !("expirationTime" in input) ||
    input.expirationTime === undefined ||
    !("keys" in input) ||
    !input.keys ||
    typeof input.keys !== "object" ||
    !("p256dh" in input.keys) ||
    !("auth" in input.keys) ||
    typeof input.keys.p256dh !== "string" ||
    input.keys.p256dh.length !== 87 ||
    typeof input.keys.auth !== "string" ||
    input.keys.auth.length !== 22
  )
    throw Error("subscription");
  const sub = normalizeWebPushSubscription(input);
  if (
    sub.keys.p256dh !== input.keys.p256dh ||
    sub.keys.auth !== input.keys.auth
  )
    throw Error("encoding");
  ECDH.convertKey(Buffer.from(sub.keys.p256dh, "base64url"), "prime256v1");
  endpointOf((input as { endpoint?: unknown }).endpoint);
  return sub;
}

export function retryDelay(attempt: number, header: string | null) {
  const base = 1000 * 2 ** (attempt - 1);
  let delay = 0;
  if (header && /^\d+$/.test(header)) delay = Number(header) * 1000;
  else if (header?.endsWith("GMT")) delay = Date.parse(header) - Date.now();
  return Math.min(
    3600000,
    Math.max(delay || 0, base + Math.floor(Math.random() * base)),
  );
}

type Source = Message & { chat: Pick<Chat, "type" | "scope"> };

function messageMentionsRecipient(
  body: string,
  displayName: string,
  email: string,
): boolean {
  const haystack = body.normalize("NFKC").toLocaleLowerCase();
  const normalizedName = displayName
    .normalize("NFKC")
    .replace(/\s+/gu, " ")
    .trim()
    .toLocaleLowerCase();
  const emailLocalPart = email
    .split("@", 1)[0]
    ?.normalize("NFKC")
    .trim()
    .toLocaleLowerCase();
  const candidates = new Set(
    [normalizedName, emailLocalPart]
      .filter((candidate): candidate is string => Boolean(candidate))
      .filter((candidate) => candidate.length <= 80),
  );

  return [...candidates].some((candidate) => {
    const mention = `@${candidate}`;
    let offset = haystack.indexOf(mention);
    while (offset >= 0) {
      const after = haystack[offset + mention.length];
      if (!after || /[\s.,!?;:()\[\]{}<>]/u.test(after)) return true;
      offset = haystack.indexOf(mention, offset + mention.length);
    }
    return false;
  });
}

export function eligible(
  m: Source,
  user: Pick<User, "email" | "displayName" | "roles" | "status">,
  member: ChatMember | null,
  prefs: ConversationNotificationPreference | null,
) {
  if (
    !member ||
    m.deletedAt ||
    !m.senderId ||
    user.status !== "ACTIVE" ||
    !user.roles.length
  )
    return false;
  if (
    user.roles.includes("CUSTOMER") &&
    (user.roles.length !== 1 ||
      member.role !== "GUEST" ||
      m.chat.type !== "CLIENT" ||
      m.chat.scope !== "EXTERNAL")
  )
    return false;
  if (prefs?.mode === "muted")
    return !!prefs.mutedUntil && prefs.mutedUntil.getTime() <= Date.now();
  return (
    prefs?.mode !== "mentions" ||
    messageMentionsRecipient(m.text ?? "", user.displayName, user.email)
  );
}

export function payload(
  m: Source,
  prefs: GlobalNotificationPreference | null,
): SafePushNotificationInput {
  const preview =
    prefs?.showPreviews === true &&
    m.chat.scope === "INTERNAL" &&
    m.chat.type !== "CLIENT" &&
    !/(?:https?:\/\/|\S+@\S+|Bearer\s|(?:password|token|secret)\s*[:=]|[a-z0-9_-]{40,})/i.test(
      m.text ?? "",
    );
  return {
    kind: "message",
    url: "/?source=notification&conversation=" + m.chatId,
    tag: "message-" + m.chatId,
    timestamp: m.createdAt.getTime(),
    silent: prefs?.soundEnabled === false,
    renotify: false,
    preview,
    ...(preview
      ? { title: "D_Chat", body: m.text?.slice(0, 180) || "Новое сообщение" }
      : {}),
  };
}
