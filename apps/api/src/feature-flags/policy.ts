import type { AdminFeatureFlag, EffectiveFlags, FeatureKey, UpdateFeatureFlag } from "@d-chat/contracts";
import { BadRequestException, ForbiddenException } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import type { Prisma, TenantFeatureFlag } from "@prisma/client";
import { recordingAccess } from "../modules/media/receive-upload";

const definitions = [
  { key: "voice_messages", name: "Голосовые сообщения", description: "Запись и отправка голосовых сообщений" },
  { key: "video_messages", name: "Видеосообщения", description: "Запись и отправка видеозаметок" },
  { key: "message_forwarding", name: "Пересылка сообщений", description: "Пересылка текста и вложений в доступные чаты" },
  { key: "external_guests", name: "Внешние участники", description: "Выдача и принятие приглашений в клиентские чаты. Доступ действующих участников сохраняется." },
] as const;

export function parseFlag(key: string, body: unknown): UpdateFeatureFlag & {key: FeatureKey} {
  const definition = definitions.find(item => item.key === key);
  if (!definition || !body || typeof body !== "object" || Object.keys(body).length !== 1 ||
      !Object.hasOwn(body, "enabled") || !("enabled" in body) || typeof body.enabled !== "boolean") {
    throw new BadRequestException("Invalid feature flag");
  }
  return { key: definition.key, enabled: body.enabled };
}

export function projectFlags(rows: TenantFeatureFlag[], config: ConfigService, tenantId: string) {
  const preview = recordingAccess(config, tenantId);
  const effective: EffectiveFlags = {
    voice_messages: preview.voice, video_messages: preview.video, message_forwarding: true, external_guests: true,
  };
  const flags = definitions.map(({ key, name, description }): AdminFeatureFlag => {
    const row = rows.find(item => item.key === key);
    const enabled = row?.enabled ?? true;
    effective[key] &&= enabled;
    return {
      key, name, description, scope: "tenant", enabled, effectiveEnabled: effective[key],
      updatedAt: row?.updatedAt.toISOString() ?? null, updatedBy: row?.updatedBy ?? null,
    };
  });
  return { flags, effective };
}

type Reader = Pick<Prisma.TransactionClient, "tenantFeatureFlag">;

export async function readFlags(db: Reader, config: ConfigService, tenantId: string) {
  return projectFlags(await db.tenantFeatureFlag.findMany({ where: {tenantId} }), config, tenantId);
}

// The tenant row also protects default-on keys which have no row to lock yet.
export async function commitFlags(tx: Prisma.TransactionClient, config: ConfigService, tenantId: string) {
  await tx.$queryRaw`SELECT id FROM "Tenant" WHERE id = ${tenantId}::uuid FOR SHARE`;
  return (await readFlags(tx, config, tenantId)).effective;
}

export function enforce(flags: EffectiveFlags, kind: string, forwarding: boolean) {
  if (forwarding && !flags.message_forwarding) {
    throw new ForbiddenException({ code: "FEATURE_DISABLED", message: "Forwarding is disabled" });
  }
  if ((kind === "VOICE" && !flags.voice_messages) || (kind === "VIDEO" && !flags.video_messages)) {
    throw new ForbiddenException("RECORDING_DISABLED");
  }
}

export async function recordingPermissions(db: Reader, config: ConfigService, tenantId: string, canPost: boolean) {
  const { effective } = await readFlags(db, config, tenantId);
  return { voice: canPost && effective.voice_messages, video: canPost && effective.video_messages };
}
