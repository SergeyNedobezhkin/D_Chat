import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { featureFlags } from "@/db/schema";
import { ApiError } from "./http";

const DEFAULTS = {
  voice_messages: true,
  video_messages: true,
  calls: true,
  external_guests: true,
  message_forwarding: true,
  crm_sync: false,
} as const;

export type RuntimeFeature = keyof typeof DEFAULTS;
export type EffectiveFeatureFlags = Record<RuntimeFeature, boolean>;

export async function getEffectiveFeatureFlags(
  tenantId: string,
): Promise<EffectiveFeatureFlags> {
  const rows = await getDb()
    .select({ key: featureFlags.key, enabled: featureFlags.enabled })
    .from(featureFlags)
    .where(eq(featureFlags.tenantId, tenantId));
  const effective = { ...DEFAULTS } as EffectiveFeatureFlags;
  for (const row of rows) {
    if (row.key in effective) {
      effective[row.key as RuntimeFeature] = row.enabled;
    }
  }
  return effective;
}

export async function requireFeatureEnabled(
  tenantId: string,
  key: RuntimeFeature,
): Promise<void> {
  if (!(await isFeatureEnabled(tenantId, key))) {
    throw new ApiError(
      403,
      "FEATURE_DISABLED",
      `The ${key} feature is disabled for this workspace.`,
    );
  }
}

export async function isFeatureEnabled(
  tenantId: string,
  key: RuntimeFeature,
): Promise<boolean> {
  const [saved] = await getDb()
    .select({ enabled: featureFlags.enabled })
    .from(featureFlags)
    .where(
      and(eq(featureFlags.tenantId, tenantId), eq(featureFlags.key, key)),
    )
    .limit(1);
  return saved?.enabled ?? DEFAULTS[key];
}
