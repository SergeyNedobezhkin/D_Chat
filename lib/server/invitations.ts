import { and, desc, eq, lt, or, sql } from "drizzle-orm";
import { getDb } from "@/db";
import {
  auditLog,
  authAccounts,
  authRequests,
  conversations,
  invitations,
  members,
  tenants,
  users,
  type Invitation,
  type User,
} from "@/db/schema";
import { requireConversationAccess, validateResourceId } from "./access";
import { normalizeIdentityEmail, requireTenantRole } from "./auth";
import {
  hashPassword,
  keyedFingerprint,
  randomToken,
  sha256Base64Url,
  verifyPassword,
} from "./auth-crypto";
import { consumeAuthRateLimit } from "./auth-rate-limit";
import {
  ApiError,
  optionalString,
  requiredString,
} from "./http";
import { requireFeatureEnabled } from "./feature-access";
import { isUniqueConstraintError } from "./idempotency";
import { getPublicOrigin } from "./oauth";
import { caseFoldSearchSql } from "./search-pattern";

const TENANT_ROLES = [
  "admin",
  "manager",
  "member",
  "auditor",
  "guest",
] as const;
const MEMBER_ROLES = ["admin", "member", "guest"] as const;
const ACCOUNT_TYPES = ["internal", "customer"] as const;
const INVITATION_STATUSES = [
  "pending",
  "accepted",
  "revoked",
  "expired",
] as const;
const INVITATION_AUTH_SCOPE = "invitation.accept.local";
const INVITATION_AUTH_REQUEST_RETENTION_MS = 24 * 60 * 60 * 1_000;

export type PublicInvitation = Omit<Invitation, "tenantId" | "tokenHash"> & {
  role: Invitation["tenantRole"];
  invitedByName: string | null;
  inviteUrl?: string;
};

type InvitationIssueOptions = {
  administrative?: boolean;
};

export async function issueInvitation(
  viewer: User,
  input: Record<string, unknown>,
  request: Request,
  requestId: string,
  options: InvitationIssueOptions = {},
): Promise<{
  invitation: PublicInvitation;
}> {
  if (viewer.accountType !== "internal") {
    throw new ApiError(
      403,
      "INVITATION_FORBIDDEN",
      "Customer accounts cannot issue invitations.",
    );
  }
  requireTenantRole(
    viewer,
    options.administrative
      ? ["owner", "admin"]
      : ["owner", "admin", "manager"],
  );

  const email = parseEmail(input.email);
  const displayName = optionalString(input.displayName, "displayName", {
    max: 80,
  });
  const conversationId = optionalString(
    input.conversationId,
    "conversationId",
    { max: 100, pattern: /^[A-Za-z0-9:_-]{1,100}$/ },
  );
  const accountType = parseEnum(
    input.accountType ?? "internal",
    "accountType",
    ACCOUNT_TYPES,
  );
  const requestedTenantRole = options.administrative
    ? parseEnum(
        input.role ??
          input.tenantRole ??
          (accountType === "customer" ? "guest" : "member"),
        "role",
        TENANT_ROLES,
      )
    : accountType === "customer"
      ? "guest"
      : "member";
  const requestedMemberRole = parseEnum(
    input.memberRole ??
      (!options.administrative ? input.role : undefined) ??
      (accountType === "customer" ? "guest" : "member"),
    "memberRole",
    MEMBER_ROLES,
  );
  if (
    accountType === "customer" &&
    (requestedTenantRole !== "guest" || requestedMemberRole !== "guest")
  ) {
    throw new ApiError(
      400,
      "CONTOUR_ROLE_MISMATCH",
      "Customer invitations must use the guest role.",
    );
  }
  const tenantRole =
    accountType === "customer" ? "guest" : requestedTenantRole;
  const memberRole =
    accountType === "customer" ? "guest" : requestedMemberRole;
  const expiresInHours = parseHours(input.expiresInHours);
  optionalString(input.clientNonce, "clientNonce", {
    max: 100,
    pattern: /^[A-Za-z0-9._:-]{8,100}$/,
  });
  if (accountType === "customer") {
    await requireFeatureEnabled(viewer.tenantId, "external_guests");
  }

  if (tenantRole === "admin" && viewer.role !== "owner") {
    throw new ApiError(
      403,
      "ROLE_FORBIDDEN",
      "Only a workspace owner can invite another administrator.",
    );
  }

  if (conversationId) {
    validateResourceId(conversationId, "conversationId");
    const access = await requireConversationAccess(
      viewer,
      conversationId,
      "read",
    );
    if (access.conversation.kind === "direct") {
      throw new ApiError(
        409,
        "INVITATION_TARGET_UNAVAILABLE",
        "Direct conversations cannot accept invitation-based membership.",
      );
    }
    const canInvite =
      ["owner", "admin", "manager"].includes(viewer.role) ||
      ["owner", "admin"].includes(access.membership.role);
    if (!canInvite) {
      throw new ApiError(
        403,
        "INVITATION_FORBIDDEN",
        "You cannot invite members to this conversation.",
      );
    }
    if (
      (access.conversation.kind === "customer") !==
      (accountType === "customer")
    ) {
      throw new ApiError(
        400,
        "CONTOUR_MISMATCH",
        "The invitation account type does not match the conversation contour.",
      );
    }
  } else if (!options.administrative) {
    requireTenantRole(viewer, ["owner", "admin"]);
  }

  const db = getDb();
  const [crossTenantUser] = await db
    .select({
      tenantId: users.tenantId,
      accountType: users.accountType,
      status: users.status,
    })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);
  if (crossTenantUser && crossTenantUser.tenantId !== viewer.tenantId) {
    throw new ApiError(
      409,
      "INVITATION_UNAVAILABLE",
      "This email cannot be invited to the workspace.",
    );
  }
  if (crossTenantUser?.status === "disabled") {
    throw new ApiError(
      409,
      "ACCOUNT_DISABLED",
      "A centrally disabled account cannot be reactivated by an invitation.",
    );
  }
  if (
    conversationId &&
    crossTenantUser?.status === "active" &&
    crossTenantUser.accountType !== accountType
  ) {
    throw new ApiError(
      409,
      "CONTOUR_MISMATCH",
      "The existing account does not match the conversation contour.",
    );
  }

  const now = new Date().toISOString();
  const expiresAt = new Date(
    Date.parse(now) + expiresInHours * 60 * 60 * 1_000,
  ).toISOString();
  const invitationId = `invite_${crypto.randomUUID()}`;
  const token = randomToken(32);
  const tokenHash = await sha256Base64Url(`dchat-invite-v1:${token}`);
  const row = {
    id: invitationId,
    tenantId: viewer.tenantId,
    conversationId,
    email,
    displayName,
    tenantRole,
    memberRole,
    accountType,
    tokenHash,
    status: "pending" as const,
    invitedBy: viewer.id,
    expiresAt,
    createdAt: now,
    updatedAt: now,
  } satisfies typeof invitations.$inferInsert;

  await db.batch([
    db
      .update(invitations)
      .set({ status: "revoked", revokedAt: now, updatedAt: now })
      .where(
        and(
          eq(invitations.tenantId, viewer.tenantId),
          eq(invitations.email, email),
          eq(invitations.status, "pending"),
          conversationId
            ? eq(invitations.conversationId, conversationId)
            : undefined,
        ),
      ),
    db.insert(invitations).values(row),
    db.insert(auditLog).values({
      id: `audit_${crypto.randomUUID()}`,
      tenantId: viewer.tenantId,
      actorId: viewer.id,
      action: "invitation.issue",
      entityType: "invitation",
      entityId: invitationId,
      conversationId,
      metadataJson: JSON.stringify({
        requestId,
        accountType,
        tenantRole,
        memberRole,
        expiresAt,
      }),
      occurredAt: now,
    }),
  ]);

  const inviteUrl = new URL("/invite", getPublicOrigin(request));
  inviteUrl.hash = new URLSearchParams({ token }).toString();
  return {
    invitation: {
      ...stripInvitation(row as Invitation),
      invitedByName: viewer.displayName,
      inviteUrl: inviteUrl.toString(),
    },
  };
}

export async function listInvitations(
  viewer: User,
  options: {
    status?: string | null;
    query?: string;
    limit: number;
    cursor?: string | null;
    administrative?: boolean;
  },
): Promise<{ invitations: PublicInvitation[]; cursor: string | null }> {
  requireInternalInvitationManager(viewer);
  requireTenantRole(
    viewer,
    options.administrative
      ? ["owner", "admin"]
      : ["owner", "admin", "manager"],
  );
  const status = options.status
    ? parseEnum(options.status, "status", INVITATION_STATUSES)
    : null;
  const cursor = options.cursor ? decodeCursor(options.cursor) : null;
  const query = options.query?.trim().toLocaleLowerCase("en-US") ?? "";
  if (query.length > 100) {
    throw new ApiError(400, "INVALID_QUERY", "q must not exceed 100 characters.");
  }
  const limit = Math.min(Math.max(options.limit, 1), 100);
  const rows = await getDb()
    .select({
      invitation: invitations,
      invitedByName: users.displayName,
    })
    .from(invitations)
    .leftJoin(
      users,
      and(
        eq(users.id, invitations.invitedBy),
        eq(users.tenantId, invitations.tenantId),
      ),
    )
    .where(
      and(
        eq(invitations.tenantId, viewer.tenantId),
        status ? eq(invitations.status, status) : undefined,
        query
          ? sql`(
              instr(${sql.raw(caseFoldSearchSql('"invitations"."email"', query))}, ${query}) > 0
              or instr(${sql.raw(caseFoldSearchSql('"invitations"."display_name"', query))}, ${query}) > 0
            )`
          : undefined,
        cursor
          ? or(
              lt(invitations.createdAt, cursor.createdAt),
              and(
                eq(invitations.createdAt, cursor.createdAt),
                lt(invitations.id, cursor.id),
              ),
            )
          : undefined,
      ),
    )
    .orderBy(desc(invitations.createdAt), desc(invitations.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  return {
    invitations: page.map(({ invitation, invitedByName }) => ({
      ...stripInvitation(invitation),
      invitedByName,
    })),
    cursor:
      hasMore && page.length
        ? encodeCursor(page[page.length - 1]!.invitation)
        : null,
  };
}

export async function revokeInvitation(
  viewer: User,
  invitationId: string,
  requestId: string,
  administrative = false,
): Promise<PublicInvitation> {
  validateResourceId(invitationId, "invitationId");
  requireInternalInvitationManager(viewer);
  requireTenantRole(
    viewer,
    administrative
      ? ["owner", "admin"]
      : ["owner", "admin", "manager"],
  );
  const db = getDb();
  const [row] = await db
    .select()
    .from(invitations)
    .where(
      and(
        eq(invitations.id, invitationId),
        eq(invitations.tenantId, viewer.tenantId),
      ),
    )
    .limit(1);
  if (!row) {
    throw new ApiError(404, "INVITATION_NOT_FOUND", "Invitation not found.");
  }
  if (row.status !== "pending") {
    throw new ApiError(
      409,
      "INVITATION_NOT_PENDING",
      "Only pending invitations can be revoked.",
    );
  }
  const now = new Date().toISOString();
  const guardUserId = `invite_guard_${crypto.randomUUID()}`;
  try {
    await db.batch([
      db.insert(auditLog).values({
        id: `audit_${crypto.randomUUID()}`,
        tenantId: viewer.tenantId,
        actorId: sql<string>`case
          when exists (
            select 1
            from ${invitations}
            where ${invitations.id} = ${row.id}
              and ${invitations.tenantId} = ${viewer.tenantId}
              and ${invitations.status} = 'pending'
          )
          then ${viewer.id}
          else ${guardUserId}
        end`,
        action: "invitation.revoke",
        entityType: "invitation",
        entityId: row.id,
        conversationId: row.conversationId,
        metadataJson: JSON.stringify({ requestId }),
        occurredAt: now,
      }),
      db
        .update(invitations)
        .set({ status: "revoked", revokedAt: now, updatedAt: now })
        .where(
          and(
            eq(invitations.id, row.id),
            eq(invitations.tenantId, viewer.tenantId),
            eq(invitations.status, "pending"),
          ),
        ),
    ]);
  } catch (error) {
    const [latest] = await db
      .select({ status: invitations.status })
      .from(invitations)
      .where(
        and(
          eq(invitations.id, row.id),
          eq(invitations.tenantId, viewer.tenantId),
        ),
      )
      .limit(1);
    if (!latest || latest.status !== "pending") {
      throw new ApiError(
        409,
        "INVITATION_NOT_PENDING",
        "Only pending invitations can be revoked.",
      );
    }
    throw error;
  }
  return {
    ...stripInvitation({
      ...row,
      status: "revoked",
      revokedAt: now,
      updatedAt: now,
    }),
    invitedByName: null,
  };
}

export async function acceptInvitation(
  request: Request,
  input: Record<string, unknown>,
  requestId: string,
  authenticatedViewer: User | null = null,
): Promise<{
  invitation: PublicInvitation;
  user: User;
  deduplicated: boolean;
  provisioned: boolean;
}> {
  const token = parseInvitationToken(input.token);
  const mode = parseInvitationAcceptMode(input.mode);
  const displayName =
    mode === "local" ? parseInvitationDisplayName(input.displayName) : null;
  const password =
    mode === "local" ? parseInvitationPassword(input.password) : null;
  const clientNonce = parseInvitationClientNonce(input.clientNonce);
  if (mode === "existing" && !authenticatedViewer) {
    throw new ApiError(
      401,
      "AUTH_REQUIRED",
      "Sign in before accepting this invitation with an existing account.",
    );
  }
  const tokenHash = await sha256Base64Url(`dchat-invite-v1:${token}`);
  await Promise.all([
    consumeAuthRateLimit(request, {
      action: "invitation-accept-ip",
      limit: 12,
      windowSeconds: 15 * 60,
    }),
    consumeAuthRateLimit(request, {
      action: "invitation-accept-token",
      discriminator: tokenHash,
      scopeByAddress: false,
      limit: 8,
      windowSeconds: 15 * 60,
    }),
  ]);

  const [nonceHash, requestHash] = await Promise.all([
    keyedFingerprint(`invitation-accept-nonce:${clientNonce}`),
    keyedFingerprint(
      JSON.stringify([
        "invitation-accept-v2",
        mode,
        tokenHash,
        displayName,
        password,
        mode === "existing" ? authenticatedViewer?.id ?? null : null,
      ]),
    ),
  ]);
  const db = getDb();
  const now = new Date().toISOString();

  await db
    .delete(authRequests)
    .where(lt(authRequests.expiresAt, now));
  const [existingRequest] = await db
    .select()
    .from(authRequests)
    .where(
      and(
        eq(authRequests.scope, INVITATION_AUTH_SCOPE),
        eq(authRequests.nonceHash, nonceHash),
      ),
    )
    .limit(1);
  if (existingRequest) {
    if (existingRequest.requestHash !== requestHash) {
      throw new ApiError(
        409,
        "IDEMPOTENCY_KEY_REUSED",
        "clientNonce was already used with a different invitation request.",
      );
    }
    const replay = await findAcceptedInvitationReplay(
      tokenHash,
      existingRequest.resultUserId,
      mode,
      password,
      authenticatedViewer,
    );
    if (!replay) {
      throw new ApiError(
        409,
        "IDEMPOTENCY_RESULT_UNAVAILABLE",
        "The completed invitation request cannot be replayed.",
      );
    }
    return { ...replay, deduplicated: true, provisioned: mode === "local" };
  }

  const [row] = await db
    .select()
    .from(invitations)
    .where(eq(invitations.tokenHash, tokenHash))
    .limit(1);
  if (!row) {
    throw new ApiError(
      404,
      "INVITATION_NOT_FOUND",
      "Invitation is invalid or no longer available.",
    );
  }
  if (row.status !== "pending") {
    throw new ApiError(
      409,
      "INVITATION_NOT_PENDING",
      "Invitation is no longer pending.",
    );
  }
  if (Date.parse(row.expiresAt) <= Date.parse(now)) {
    await db
      .update(invitations)
      .set({ status: "expired", updatedAt: now })
      .where(
        and(
          eq(invitations.id, row.id),
          eq(invitations.status, "pending"),
        ),
      );
    throw new ApiError(410, "INVITATION_EXPIRED", "Invitation has expired.");
  }

  const [tenant] = await db
    .select({ status: tenants.status })
    .from(tenants)
    .where(eq(tenants.id, row.tenantId))
    .limit(1);
  if (!tenant || tenant.status !== "active") {
    throw new ApiError(
      403,
      "TENANT_SUSPENDED",
      "This D_Chat workspace is not active.",
    );
  }
  if (row.accountType === "customer") {
    await requireFeatureEnabled(row.tenantId, "external_guests");
  }

  const [existingUser] = await db
    .select()
    .from(users)
    .where(eq(users.email, row.email))
    .limit(1);
  if (existingUser && existingUser.tenantId !== row.tenantId) {
    throw new ApiError(
      409,
      "INVITATION_UNAVAILABLE",
      "This invitation cannot be accepted.",
    );
  }
  if (existingUser?.status === "disabled") {
    throw new ApiError(
      409,
      "ACCOUNT_DISABLED",
      "A centrally disabled account cannot be reactivated by an invitation.",
    );
  }

  let targetIsChannel = false;
  if (row.conversationId) {
    const [conversation] = await db
      .select({ kind: conversations.kind })
      .from(conversations)
      .where(
        and(
          eq(conversations.id, row.conversationId),
          eq(conversations.tenantId, row.tenantId),
        ),
      )
      .limit(1);
    if (!conversation) {
      throw new ApiError(
        410,
        "INVITATION_TARGET_UNAVAILABLE",
        "The invitation conversation is no longer available.",
      );
    }
    if (conversation.kind === "direct") {
      throw new ApiError(
        410,
        "INVITATION_TARGET_UNAVAILABLE",
        "Direct conversations cannot accept invitation-based membership.",
      );
    }
    targetIsChannel = conversation.kind === "channel";
    if (
      (conversation.kind === "customer") !==
      ((existingUser?.accountType ?? row.accountType) === "customer")
    ) {
      throw new ApiError(
        409,
        "CONTOUR_MISMATCH",
        existingUser
          ? "The existing account does not match the conversation contour."
          : "The invited account does not match the conversation contour.",
      );
    }
  }

  if (existingUser) {
    if (
      mode !== "existing" ||
      !authenticatedViewer ||
      authenticatedViewer.id !== existingUser.id ||
      authenticatedViewer.email !== row.email ||
      authenticatedViewer.tenantId !== row.tenantId
    ) {
      throw new ApiError(
        409,
        "INVITATION_ACCOUNT_EXISTS",
        "An account with this email already exists. Sign in without changing the existing account.",
      );
    }
  } else if (mode === "existing") {
    throw new ApiError(
      409,
      "INVITATION_ACCOUNT_MISMATCH",
      "The signed-in account does not match this invitation.",
    );
  }

  const provisioned = !existingUser;
  const passwordHash =
    provisioned && password ? await hashPassword(password) : null;
  const newUser = provisioned
    ? ({
        id: `user_${crypto.randomUUID()}`,
        tenantId: row.tenantId,
        email: row.email,
        displayName: displayName!,
        avatarUrl: null,
        role: row.accountType === "customer" ? "guest" : row.tenantRole,
        accountType: row.accountType,
        status: "active" as const,
        lastSeenAt: now,
        createdAt: now,
        updatedAt: now,
      } satisfies typeof users.$inferInsert)
    : null;
  const user = (existingUser ?? newUser) as User;
  const effectiveMemberRole =
    row.accountType === "customer" ? "guest" : row.memberRole;
  const guardUserId = `invite_guard_${crypto.randomUUID()}`;

  const writes = [
    db.insert(authRequests).values({
      scope: INVITATION_AUTH_SCOPE,
      nonceHash,
      requestHash,
      // This FK-backed compare-and-set guard aborts the complete D1 batch if
      // an expiration/revocation/acceptance won the race after the read above.
      resultUserId: sql<string>`case
        when exists (
          select 1
          from ${invitations}
          where ${invitations.id} = ${row.id}
            and ${invitations.tokenHash} = ${tokenHash}
            and ${invitations.status} = 'pending'
            and ${invitations.expiresAt} > ${now}
        )
        then ${user.id}
        else ${guardUserId}
      end`,
      createdAt: now,
      expiresAt: new Date(
        Date.parse(now) + INVITATION_AUTH_REQUEST_RETENTION_MS,
      ).toISOString(),
    }),
    db
      .update(invitations)
      .set({
        status: "accepted",
        acceptedBy: user.id,
        acceptedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(invitations.id, row.id),
          eq(invitations.status, "pending"),
        ),
      ),
    ...(row.conversationId
      ? [
          db
            .insert(members)
            .values({
              tenantId: row.tenantId,
              conversationId: row.conversationId,
              userId: user.id,
              role: effectiveMemberRole,
              canPost:
                !targetIsChannel || effectiveMemberRole === "admin",
              joinedAt: now,
            })
            .onConflictDoNothing(),
        ]
      : []),
    db.insert(auditLog).values({
      id: `audit_${crypto.randomUUID()}`,
      tenantId: row.tenantId,
      actorId: user.id,
      action: "invitation.accept",
      entityType: "invitation",
      entityId: row.id,
      conversationId: row.conversationId,
      metadataJson: JSON.stringify({ requestId, method: mode }),
      occurredAt: now,
    }),
  ] as const;
  try {
    if (newUser && passwordHash) {
      await db.batch([
        db.insert(users).values(newUser),
        db.insert(authAccounts).values({
          id: `auth_${crypto.randomUUID()}`,
          userId: newUser.id,
          provider: "local",
          providerSubject: row.email,
          passwordHash,
          createdAt: now,
          updatedAt: now,
          lastLoginAt: now,
        }),
        ...writes,
      ]);
    } else {
      await db.batch(writes);
    }
  } catch (error) {
    const [completedRequest] = await db
      .select()
      .from(authRequests)
      .where(
        and(
          eq(authRequests.scope, INVITATION_AUTH_SCOPE),
          eq(authRequests.nonceHash, nonceHash),
        ),
      )
      .limit(1);
    if (completedRequest?.requestHash === requestHash) {
      const replay = await findAcceptedInvitationReplay(
        tokenHash,
        completedRequest.resultUserId,
        mode,
        password,
        authenticatedViewer,
      );
      if (replay) {
        return {
          ...replay,
          deduplicated: true,
          provisioned: mode === "local",
        };
      }
    } else if (completedRequest) {
      throw new ApiError(
        409,
        "IDEMPOTENCY_KEY_REUSED",
        "clientNonce was already used with a different invitation request.",
      );
    }

    const [latestInvitation] = await db
      .select({
        status: invitations.status,
        expiresAt: invitations.expiresAt,
      })
      .from(invitations)
      .where(eq(invitations.id, row.id))
      .limit(1);
    if (
      latestInvitation &&
      Date.parse(latestInvitation.expiresAt) <= Date.now()
    ) {
      throw new ApiError(410, "INVITATION_EXPIRED", "Invitation has expired.");
    }
    if (!latestInvitation || latestInvitation.status !== "pending") {
      throw new ApiError(
        409,
        "INVITATION_NOT_PENDING",
        "Invitation is no longer pending.",
      );
    }

    if (isUniqueConstraintError(error)) {
      const [racingUser] = await db
        .select({ tenantId: users.tenantId, status: users.status })
        .from(users)
        .where(eq(users.email, row.email))
        .limit(1);
      if (
        racingUser?.tenantId === row.tenantId &&
        racingUser.status === "disabled"
      ) {
        throw new ApiError(
          409,
          "ACCOUNT_DISABLED",
          "A centrally disabled account cannot be reactivated by an invitation.",
        );
      }
      throw new ApiError(
        409,
        "INVITATION_ACCOUNT_EXISTS",
        "An account with this email already exists. Sign in without changing the existing account.",
      );
    }
    throw error;
  }

  return {
    invitation: {
      ...stripInvitation({
        ...row,
        status: "accepted",
        acceptedBy: user.id,
        acceptedAt: now,
        updatedAt: now,
      }),
      invitedByName: null,
    },
    user,
    deduplicated: false,
    provisioned,
  };
}

async function findAcceptedInvitationReplay(
  tokenHash: string,
  userId: string | null,
  mode: "local" | "existing",
  password: string | null,
  authenticatedViewer: User | null,
): Promise<{ invitation: PublicInvitation; user: User } | null> {
  if (!userId) return null;
  const db = getDb();
  const [result] = await db
    .select({
      invitation: invitations,
      user: users,
      tenantStatus: tenants.status,
    })
    .from(invitations)
    .innerJoin(
      users,
      and(
        eq(users.id, userId),
        eq(users.tenantId, invitations.tenantId),
      ),
    )
    .innerJoin(tenants, eq(tenants.id, invitations.tenantId))
    .where(
      and(
        eq(invitations.tokenHash, tokenHash),
        eq(invitations.status, "accepted"),
        eq(invitations.acceptedBy, userId),
      ),
    )
    .limit(1);
  if (!result || result.user.email !== result.invitation.email) return null;
  if (result.tenantStatus !== "active") {
    throw new ApiError(
      403,
      "TENANT_SUSPENDED",
      "This D_Chat workspace is not active.",
    );
  }
  if (result.user.status !== "active") {
    throw new ApiError(
      409,
      "ACCOUNT_DISABLED",
      "A centrally disabled account cannot be reactivated by an invitation.",
    );
  }
  if (mode === "existing") {
    if (
      !authenticatedViewer ||
      authenticatedViewer.id !== result.user.id ||
      authenticatedViewer.email !== result.invitation.email ||
      authenticatedViewer.tenantId !== result.user.tenantId
    ) {
      return null;
    }
  } else {
    if (!password) return null;
    const [account] = await db
      .select({ passwordHash: authAccounts.passwordHash })
      .from(authAccounts)
      .where(
        and(
          eq(authAccounts.userId, result.user.id),
          eq(authAccounts.provider, "local"),
          eq(authAccounts.providerSubject, result.invitation.email),
        ),
      )
      .limit(1);
    if (
      !account?.passwordHash ||
      !(await verifyPassword(password, account.passwordHash))
    ) {
      return null;
    }
  }
  return {
    invitation: {
      ...stripInvitation(result.invitation),
      invitedByName: null,
    },
    user: result.user,
  };
}

function stripInvitation(
  invitation: Invitation,
): Omit<PublicInvitation, "invitedByName" | "inviteUrl"> {
  const { tenantId: _tenantId, tokenHash: _tokenHash, ...publicValue } =
    invitation;
  void _tenantId;
  void _tokenHash;
  return { ...publicValue, role: invitation.tenantRole };
}

function requireInternalInvitationManager(viewer: User): void {
  if (viewer.accountType !== "internal") {
    throw new ApiError(
      403,
      "INVITATION_FORBIDDEN",
      "Customer accounts cannot manage invitations.",
    );
  }
}

function parseEmail(value: unknown): string {
  const email = normalizeIdentityEmail(
    typeof value === "string" ? value : null,
  );
  if (!email) {
    throw new ApiError(400, "INVALID_EMAIL", "Enter a valid email address.");
  }
  return email;
}

function parseInvitationToken(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/u.test(value)) {
    throw new ApiError(
      404,
      "INVITATION_NOT_FOUND",
      "Invitation is invalid or no longer available.",
    );
  }
  return value;
}

function parseInvitationAcceptMode(
  value: unknown,
): "local" | "existing" {
  if (value === undefined || value === null || value === "") return "local";
  const mode = requiredString(value, "mode", { max: 20 });
  if (mode !== "local" && mode !== "existing") {
    throw new ApiError(
      400,
      "INVALID_FIELD",
      "mode has an unsupported value.",
    );
  }
  return mode;
}

function parseInvitationDisplayName(value: unknown): string {
  const displayName = requiredString(value, "displayName", {
    min: 2,
    max: 80,
  });
  if (/[\u0000-\u001f\u007f]/u.test(displayName)) {
    throw new ApiError(
      400,
      "INVALID_DISPLAY_NAME",
      "displayName contains unsupported control characters.",
    );
  }
  return displayName;
}

function parseInvitationPassword(value: unknown): string {
  const password = requiredString(value, "password", {
    min: 12,
    max: 128,
    trim: false,
  });
  if (password.trim().length < 12) {
    throw new ApiError(
      400,
      "WEAK_PASSWORD",
      "Use at least 12 non-whitespace characters.",
    );
  }
  return password;
}

function parseInvitationClientNonce(value: unknown): string {
  const nonce = requiredString(value, "clientNonce", {
    min: 8,
    max: 100,
  });
  if (!/^[A-Za-z0-9._:-]+$/u.test(nonce)) {
    throw new ApiError(
      400,
      "INVALID_FIELD",
      "clientNonce has an invalid format.",
    );
  }
  return nonce;
}

function parseHours(value: unknown): number {
  if (value === undefined || value === null) return 72;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > 168
  ) {
    throw new ApiError(
      400,
      "INVALID_FIELD",
      "expiresInHours must be an integer between 1 and 168.",
    );
  }
  return value;
}

function parseEnum<const T extends readonly string[]>(
  value: unknown,
  field: string,
  allowed: T,
): T[number] {
  const parsed = requiredString(value, field, { max: 40 });
  if (!allowed.includes(parsed)) {
    throw new ApiError(
      400,
      "INVALID_FIELD",
      `${field} has an unsupported value.`,
    );
  }
  return parsed as T[number];
}

function encodeCursor(value: Pick<Invitation, "createdAt" | "id">): string {
  return btoa(JSON.stringify([value.createdAt, value.id]));
}

function decodeCursor(value: string): { createdAt: string; id: string } {
  try {
    const parsed: unknown = JSON.parse(atob(value));
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === "string" &&
      typeof parsed[1] === "string"
    ) {
      return { createdAt: parsed[0], id: parsed[1] };
    }
  } catch {
    // Converted to a stable API error below.
  }
  throw new ApiError(400, "INVALID_CURSOR", "cursor is invalid.");
}
