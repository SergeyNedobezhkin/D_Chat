import { and, count, eq } from "drizzle-orm";
import { getDb } from "@/db";
import {
  auditLog,
  conversations,
  crmOutbox,
  members,
  messageReactions,
  messages,
  operationRequests,
  receipts,
  tenants,
  users,
  type User,
} from "@/db/schema";
import {
  getTrustedSitesIdentity,
  normalizeIdentityEmail,
  requireTenantRole,
} from "./auth";
import { ApiError } from "./http";

export const DEMO_TENANT_ID = "tenant-dchat-demo";
const DEMO_OWNER_USER_ID = "usr-current-owner";

export function isDemoBootstrapEnabled(): boolean {
  return process.env.DCHAT_DEMO_BOOTSTRAP === "enabled";
}

export function assertDemoBootstrapEnabled(): void {
  if (!isDemoBootstrapEnabled()) {
    throw new ApiError(404, "NOT_FOUND", "Route not found.");
  }
}

export async function bootstrapDemo(request: Request): Promise<{
  viewer: User;
  seeded: boolean;
}> {
  assertDemoBootstrapEnabled();
  const identity = getDemoIdentity(request);
  const configuredOwnerEmail = getConfiguredDemoOwnerEmail();
  if (configuredOwnerEmail && identity.email !== configuredOwnerEmail) {
    throw new ApiError(
      403,
      "DEMO_OWNER_REQUIRED",
      "Only the configured D_Chat demo owner can provision this workspace.",
    );
  }
  const db = getDb();
  const [existingViewer] = await db
    .select()
    .from(users)
    .where(eq(users.email, identity.email))
    .limit(1);

  let viewer = existingViewer;
  let seeded = false;

  if (viewer) {
    if (viewer.tenantId !== DEMO_TENANT_ID) {
      throw new ApiError(
        409,
        "TENANT_CONFLICT",
        "This identity already belongs to another D_Chat tenant.",
      );
    }
    if (configuredOwnerEmail) {
      if (
        viewer.id !== DEMO_OWNER_USER_ID ||
        viewer.role !== "owner" ||
        viewer.accountType !== "internal" ||
        viewer.status !== "active"
      ) {
        throw new ApiError(
          409,
          "DEMO_OWNER_STATE_INVALID",
          "The configured D_Chat demo owner cannot be activated.",
        );
      }
    } else {
      requireTenantRole(viewer, ["owner", "admin"]);
    }
    const now = new Date().toISOString();
    viewer = {
      ...viewer,
      displayName: identity.displayName,
      lastSeenAt: now,
      updatedAt: now,
    };
  } else {
    const [tenantState] = await db
      .select({ total: count() })
      .from(users)
      .where(eq(users.tenantId, DEMO_TENANT_ID));

    const now = new Date().toISOString();
    if (tenantState.total > 0) {
      if (!configuredOwnerEmail) {
        throw new ApiError(
          403,
          "NOT_PROVISIONED",
          "Only an existing D_Chat administrator can re-run demo bootstrap.",
        );
      }

      const [[demoTenant], [fixedOwner], [seedSentinel]] = await Promise.all([
        db
          .select()
          .from(tenants)
          .where(eq(tenants.id, DEMO_TENANT_ID))
          .limit(1),
        db
          .select()
          .from(users)
          .where(eq(users.id, DEMO_OWNER_USER_ID))
          .limit(1),
        db
          .select()
          .from(auditLog)
          .where(eq(auditLog.id, "audit-demo-bootstrap"))
          .limit(1),
      ]);
      const trustedDemoState =
        demoTenant?.slug === "dchat-demo" &&
        demoTenant.status === "active" &&
        fixedOwner?.tenantId === DEMO_TENANT_ID &&
        fixedOwner.role === "owner" &&
        fixedOwner.accountType === "internal" &&
        fixedOwner.status === "active" &&
        seedSentinel?.tenantId === DEMO_TENANT_ID &&
        seedSentinel.action === "demo.bootstrap" &&
        seedSentinel.entityType === "tenant" &&
        seedSentinel.entityId === DEMO_TENANT_ID;
      if (!trustedDemoState) {
        throw new ApiError(
          409,
          "DEMO_STATE_INVALID",
          "The existing D_Chat demo workspace cannot be recovered safely.",
        );
      }

      await db.batch([
        db
          .update(users)
          .set({
            email: identity.email,
            displayName: identity.displayName,
            lastSeenAt: now,
            updatedAt: now,
          })
          .where(
            and(
              eq(users.id, DEMO_OWNER_USER_ID),
              eq(users.tenantId, DEMO_TENANT_ID),
              eq(users.role, "owner"),
              eq(users.accountType, "internal"),
              eq(users.status, "active"),
            ),
          ),
        db
          .insert(auditLog)
          .values({
            id: `audit-demo-owner-rebound-${crypto.randomUUID()}`,
            tenantId: DEMO_TENANT_ID,
            actorId: DEMO_OWNER_USER_ID,
            action: "demo.owner.rebound",
            entityType: "tenant",
            entityId: DEMO_TENANT_ID,
            metadataJson: JSON.stringify({
              source: "configured-demo-owner",
              reason: "owner-recovery",
            }),
            occurredAt: now,
          })
          .onConflictDoNothing(),
      ]);

      const [reboundOwner] = await db
        .select()
        .from(users)
        .where(
          and(
            eq(users.id, DEMO_OWNER_USER_ID),
            eq(users.tenantId, DEMO_TENANT_ID),
            eq(users.email, identity.email),
            eq(users.role, "owner"),
            eq(users.accountType, "internal"),
            eq(users.status, "active"),
          ),
        )
        .limit(1);
      if (!reboundOwner) {
        throw new ApiError(
          409,
          "DEMO_OWNER_REBIND_FAILED",
          "The configured D_Chat demo owner could not be provisioned.",
        );
      }
      viewer = reboundOwner;
      seeded = false;
    } else {
      const [
        [tenantRows],
        [conversationRows],
        [memberRows],
        [messageRows],
        [receiptRows],
        [reactionRows],
        [operationRows],
        [auditRows],
        [outboxRows],
      ] = await Promise.all([
        db
          .select({ total: count() })
          .from(tenants)
          .where(eq(tenants.id, DEMO_TENANT_ID)),
        db
          .select({ total: count() })
          .from(conversations)
          .where(eq(conversations.tenantId, DEMO_TENANT_ID)),
        db
          .select({ total: count() })
          .from(members)
          .where(eq(members.tenantId, DEMO_TENANT_ID)),
        db
          .select({ total: count() })
          .from(messages)
          .where(eq(messages.tenantId, DEMO_TENANT_ID)),
        db
          .select({ total: count() })
          .from(receipts)
          .where(eq(receipts.tenantId, DEMO_TENANT_ID)),
        db
          .select({ total: count() })
          .from(messageReactions)
          .where(eq(messageReactions.tenantId, DEMO_TENANT_ID)),
        db
          .select({ total: count() })
          .from(operationRequests)
          .where(eq(operationRequests.tenantId, DEMO_TENANT_ID)),
        db
          .select({ total: count() })
          .from(auditLog)
          .where(eq(auditLog.tenantId, DEMO_TENANT_ID)),
        db
          .select({ total: count() })
          .from(crmOutbox)
          .where(eq(crmOutbox.tenantId, DEMO_TENANT_ID)),
      ]);
      const hasPreexistingDemoState = [
        tenantRows,
        conversationRows,
        memberRows,
        messageRows,
        receiptRows,
        reactionRows,
        operationRows,
        auditRows,
        outboxRows,
      ].some((row) => row.total > 0);
      if (hasPreexistingDemoState) {
        throw new ApiError(
          409,
          "DEMO_STATE_INVALID",
          "The existing D_Chat demo workspace cannot be seeded safely.",
        );
      }

      viewer = {
        id: DEMO_OWNER_USER_ID,
        tenantId: DEMO_TENANT_ID,
        email: identity.email,
        displayName: identity.displayName,
        avatarUrl: null,
        avatarObjectKey: null,
        jobTitle: null,
        bio: null,
        presenceState: "available",
        statusEmoji: null,
        statusText: null,
        statusExpiresAt: null,
        accentColor: "sapphire",
        profileBadge: "none",
        chatDensity: "comfortable",
        chatWallpaper: "midnight",
        motionEnabled: true,
        enterToSend: true,
        showMessagePreview: true,
        callNoiseSuppression: true,
        callAutoGain: true,
        callHdVideo: true,
        callMirrorVideo: true,
        role: "owner",
        accountType: "internal",
        status: "active",
        lastSeenAt: now,
        createdAt: now,
        updatedAt: now,
      };
      seeded = true;
    }
  }

  await seedDemoRows(viewer);
  return { viewer, seeded };
}

async function seedDemoRows(viewer: User): Promise<void> {
  const db = getDb();
  const now = Date.now();
  const ago = (minutes: number) =>
    new Date(now - minutes * 60_000).toISOString();

  const demoUsers = [
    {
      ...viewer,
      lastSeenAt: ago(1),
      updatedAt: ago(1),
    },
    {
      id: "usr-alina",
      tenantId: DEMO_TENANT_ID,
      email: "alina.petrova@dchat.demo",
      displayName: "Алина Петрова",
      avatarUrl: null,
      role: "manager" as const,
      accountType: "internal" as const,
      status: "active" as const,
      lastSeenAt: ago(4),
      createdAt: ago(20_000),
      updatedAt: ago(4),
    },
    {
      id: "usr-maxim",
      tenantId: DEMO_TENANT_ID,
      email: "maxim.orlov@dchat.demo",
      displayName: "Максим Орлов",
      avatarUrl: null,
      role: "member" as const,
      accountType: "internal" as const,
      status: "active" as const,
      lastSeenAt: ago(18),
      createdAt: ago(18_000),
      updatedAt: ago(18),
    },
    {
      id: "usr-olga-customer",
      tenantId: DEMO_TENANT_ID,
      email: "olga@northstar.demo",
      displayName: "Ольга Соколова",
      avatarUrl: null,
      role: "guest" as const,
      accountType: "customer" as const,
      status: "active" as const,
      lastSeenAt: ago(9),
      createdAt: ago(12_000),
      updatedAt: ago(9),
    },
  ] satisfies (typeof users.$inferInsert)[];
  const demoTenant = {
    id: DEMO_TENANT_ID,
    slug: "dchat-demo",
    name: "D_Chat Demo Workspace",
    status: "active" as const,
    createdAt: ago(30_000),
    updatedAt: ago(1),
  } satisfies typeof tenants.$inferInsert;

  const demoConversations = [
    {
      id: "conv-product",
      tenantId: DEMO_TENANT_ID,
      kind: "group" as const,
      roomType: "chat" as const,
      title: "Продуктовая команда",
      status: "active" as const,
      securityLevel: "confidential" as const,
      createdBy: viewer.id,
      lastMessageAt: ago(16),
      lastMessagePreview: "Соберу короткий чек-лист перед релизом.",
      createdAt: ago(8_000),
      updatedAt: ago(16),
    },
    {
      id: "conv-direct-alina",
      tenantId: DEMO_TENANT_ID,
      kind: "direct" as const,
      roomType: "chat" as const,
      title: "Алина Петрова",
      status: "active" as const,
      securityLevel: "standard" as const,
      createdBy: viewer.id,
      lastMessageAt: ago(42),
      lastMessagePreview: "Да, перенесу встречу на 15:30.",
      createdAt: ago(7_000),
      updatedAt: ago(42),
    },
    {
      id: "conv-customer-northstar",
      tenantId: DEMO_TENANT_ID,
      kind: "customer" as const,
      roomType: "meeting" as const,
      title: "Northstar · сделка #1842",
      status: "active" as const,
      securityLevel: "confidential" as const,
      createdBy: viewer.id,
      crmEntityType: "deal",
      crmEntityId: "1842",
      lastMessageAt: ago(7),
      lastMessagePreview: "Получили файл, вернёмся с комментариями сегодня.",
      createdAt: ago(6_000),
      updatedAt: ago(7),
    },
    {
      id: "conv-announcements",
      tenantId: DEMO_TENANT_ID,
      kind: "channel" as const,
      roomType: "chat" as const,
      title: "Новости компании",
      status: "active" as const,
      securityLevel: "standard" as const,
      createdBy: viewer.id,
      lastMessageAt: ago(1_440),
      lastMessagePreview: "Обновили правила работы с клиентскими чатами.",
      createdAt: ago(30_000),
      updatedAt: ago(1_440),
    },
  ] satisfies (typeof conversations.$inferInsert)[];

  const demoMembers = [
    member("conv-product", viewer.id, "owner"),
    member("conv-product", "usr-alina", "admin"),
    member("conv-product", "usr-maxim", "member"),
    member("conv-direct-alina", viewer.id, "member"),
    member("conv-direct-alina", "usr-alina", "member"),
    member("conv-customer-northstar", viewer.id, "owner"),
    member("conv-customer-northstar", "usr-alina", "admin"),
    member("conv-customer-northstar", "usr-olga-customer", "guest"),
    member("conv-announcements", viewer.id, "owner"),
    member("conv-announcements", "usr-alina", "member", false),
    member("conv-announcements", "usr-maxim", "member", false),
  ] satisfies (typeof members.$inferInsert)[];

  const demoMessages = [
    message(
      "msg-product-1",
      "conv-product",
      "usr-maxim",
      "Коллеги, сборка PWA прошла smoke-тест на iOS и Android.",
      ago(86),
    ),
    message(
      "msg-product-2",
      "conv-product",
      "usr-alina",
      "Отлично. Проверили сценарий повторного входа после отзыва сессии?",
      ago(74),
    ),
    message(
      "msg-product-3",
      "conv-product",
      viewer.id,
      "Да, refresh token ротируется, старая цепочка блокируется.",
      ago(62),
    ),
    message(
      "msg-product-4",
      "conv-product",
      "usr-alina",
      "Тогда оставляю в релизе. Нужен ещё короткий чек-лист для поддержки.",
      ago(27),
    ),
    message(
      "msg-product-5",
      "conv-product",
      "usr-maxim",
      "Соберу короткий чек-лист перед релизом.",
      ago(16),
    ),
    message(
      "msg-direct-1",
      "conv-direct-alina",
      "usr-alina",
      "Есть десять минут обсудить гостевой доступ заказчика?",
      ago(58),
    ),
    message(
      "msg-direct-2",
      "conv-direct-alina",
      viewer.id,
      "Да. Давай после продуктового синка, в 15:30.",
      ago(50),
    ),
    message(
      "msg-direct-3",
      "conv-direct-alina",
      "usr-alina",
      "Да, перенесу встречу на 15:30.",
      ago(42),
    ),
    message(
      "msg-customer-1",
      "conv-customer-northstar",
      "usr-olga-customer",
      "Добрый день! Прикрепила финальную таблицу требований к интеграции.",
      ago(35),
    ),
    message(
      "msg-customer-2",
      "conv-customer-northstar",
      "usr-alina",
      "Спасибо, Ольга. Видим документ и уже передали архитектору.",
      ago(24),
    ),
    message(
      "msg-customer-3",
      "conv-customer-northstar",
      "usr-olga-customer",
      "Отлично. Особенно важен пункт про статусы сделки в CRM.",
      ago(12),
    ),
    message(
      "msg-customer-4",
      "conv-customer-northstar",
      viewer.id,
      "Получили файл, вернёмся с комментариями сегодня.",
      ago(7),
    ),
    message(
      "msg-announcement-1",
      "conv-announcements",
      viewer.id,
      "Обновили правила работы с клиентскими чатами. Все гостевые доступы теперь имеют срок действия и фиксируются в журнале аудита.",
      ago(1_440),
    ),
  ] satisfies (typeof messages.$inferInsert)[];

  const demoReceipts = [
    receipt("msg-product-1", viewer.id, ago(85)),
    receipt("msg-product-2", viewer.id, ago(73)),
    receipt("msg-product-3", viewer.id, ago(62)),
    receipt("msg-product-4", viewer.id, ago(26)),
    receipt("msg-direct-1", viewer.id, ago(57)),
    receipt("msg-direct-2", viewer.id, ago(50)),
    receipt("msg-direct-3", viewer.id, ago(41)),
    receipt("msg-customer-1", viewer.id, ago(34)),
    receipt("msg-customer-2", viewer.id, ago(24)),
    receipt("msg-announcement-1", viewer.id, ago(1_439)),
  ] satisfies (typeof receipts.$inferInsert)[];

  const demoReactions = [
    reaction("msg-product-1", viewer.id, "👍", ago(84)),
    reaction("msg-product-1", "usr-alina", "👍", ago(83)),
    reaction("msg-product-3", "usr-alina", "✅", ago(60)),
    reaction("msg-product-3", "usr-maxim", "✅", ago(59)),
    reaction("msg-customer-1", viewer.id, "👀", ago(33)),
    reaction("msg-customer-4", "usr-olga-customer", "👍", ago(6)),
  ] satisfies (typeof messageReactions.$inferInsert)[];

  const seedAudit = {
    id: "audit-demo-bootstrap",
    tenantId: DEMO_TENANT_ID,
    actorId: viewer.id,
    action: "demo.bootstrap",
    entityType: "tenant",
    entityId: DEMO_TENANT_ID,
    metadataJson: JSON.stringify({ source: "sites-demo" }),
    occurredAt: ago(90),
  } satisfies typeof auditLog.$inferInsert;

  const seedOutbox = {
    id: "outbox-demo-deal-linked",
    tenantId: DEMO_TENANT_ID,
    aggregateType: "conversation",
    aggregateId: "conv-customer-northstar",
    eventType: "chat.conversation.linked.v1",
    payloadJson: JSON.stringify({
      conversationId: "conv-customer-northstar",
      crm: { entityType: "deal", entityId: "1842" },
    }),
    status: "processed" as const,
    attempts: 1,
    availableAt: ago(6_000),
    processedAt: ago(5_999),
    createdAt: ago(6_000),
  } satisfies typeof crmOutbox.$inferInsert;

  await db.batch([
    db.insert(tenants).values(demoTenant).onConflictDoNothing(),
    db.insert(users).values(demoUsers).onConflictDoNothing(),
    db
      .update(users)
      .set({
        email: viewer.email,
        displayName: viewer.displayName,
        lastSeenAt: viewer.lastSeenAt,
        updatedAt: viewer.updatedAt,
      })
      .where(eq(users.id, viewer.id)),
    db
      .insert(conversations)
      .values(demoConversations)
      .onConflictDoNothing(),
    db.insert(members).values(demoMembers).onConflictDoNothing(),
  ]);

  // D1/SQLite caps the number of bind parameters per statement. Keeping
  // message seed inserts deliberately small makes the bootstrap portable
  // across local Miniflare and production D1 limits.
  const messageSeedChunkSize = 5;
  for (let offset = 0; offset < demoMessages.length; offset += messageSeedChunkSize) {
    await db
      .insert(messages)
      .values(demoMessages.slice(offset, offset + messageSeedChunkSize))
      .onConflictDoNothing();
  }

  await db.batch([
    db.insert(receipts).values(demoReceipts).onConflictDoNothing(),
    db
      .insert(messageReactions)
      .values(demoReactions)
      .onConflictDoNothing(),
    db.insert(auditLog).values(seedAudit).onConflictDoNothing(),
    db.insert(crmOutbox).values(seedOutbox).onConflictDoNothing(),
  ]);
}

function getDemoIdentity(request: Request): {
  email: string;
  displayName: string;
} {
  const sitesIdentity = getTrustedSitesIdentity(request);
  if (sitesIdentity) return sitesIdentity;

  const allowFixedDevelopmentIdentity =
    process.env.NODE_ENV === "development" && isDemoBootstrapEnabled();
  if (!allowFixedDevelopmentIdentity) {
    throw new ApiError(
      401,
      "AUTH_REQUIRED",
      "An authenticated workspace identity is required.",
    );
  }

  // This identity is fixed server-side. No user-controlled development
  // header, cookie or query parameter is trusted as an authorization source.
  return {
    email: "demo.owner@dchat.local",
    displayName: "D_Chat Demo Owner",
  };
}

function getConfiguredDemoOwnerEmail(): string | null {
  const configured = process.env.DCHAT_DEMO_OWNER_EMAIL;
  if (!configured?.trim()) {
    if (process.env.NODE_ENV === "development") return null;
    throw new ApiError(
      503,
      "DEMO_OWNER_MISCONFIGURED",
      "The D_Chat demo owner is not configured correctly.",
    );
  }
  const email = normalizeIdentityEmail(configured);
  if (!email) {
    throw new ApiError(
      503,
      "DEMO_OWNER_MISCONFIGURED",
      "The D_Chat demo owner is not configured correctly.",
    );
  }
  return email;
}

function member(
  conversationId: string,
  userId: string,
  role: "owner" | "admin" | "member" | "guest",
  canPost = true,
): typeof members.$inferInsert {
  return {
    tenantId: DEMO_TENANT_ID,
    conversationId,
    userId,
    role,
    canPost,
  };
}

function message(
  id: string,
  conversationId: string,
  senderId: string,
  body: string,
  createdAt: string,
): typeof messages.$inferInsert {
  return {
    id,
    tenantId: DEMO_TENANT_ID,
    conversationId,
    senderId,
    kind: "text",
    body,
    status: "visible",
    createdAt,
  };
}

function receipt(
  messageId: string,
  userId: string,
  readAt: string,
): typeof receipts.$inferInsert {
  return {
    tenantId: DEMO_TENANT_ID,
    messageId,
    userId,
    deliveredAt: readAt,
    readAt,
  };
}

function reaction(
  messageId: string,
  userId: string,
  emoji: string,
  createdAt: string,
): typeof messageReactions.$inferInsert {
  return {
    tenantId: DEMO_TENANT_ID,
    messageId,
    userId,
    emoji,
    createdAt,
  };
}
