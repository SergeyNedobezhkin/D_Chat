import { ForbiddenException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type { AuthPrincipal } from "../../common/auth-principal";

// The principal can change during a long PUT or server-side copy.
export async function assertMediaPrincipal(tx: Prisma.TransactionClient, user: AuthPrincipal) {
  const { tenantId, userId: id, sessionId: familyId } = user;
  const now = new Date();
  const active = await tx.user.findFirst({
    where: { id, tenantId, roles: { equals: [...user.roles] }, status: "ACTIVE", tenant: { status: "ACTIVE" },
      refreshTokens: { some: { tenantId, familyId, revokedAt: null, expiresAt: { gt: now }, familyExpiresAt: { gt: now } } } },
    select: { id: true },
  });
  if (!active) throw new ForbiddenException();
}
