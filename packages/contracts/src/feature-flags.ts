export type FeatureKey = "voice_messages" | "video_messages" | "message_forwarding" | "external_guests";
export type EffectiveFlags = Record<FeatureKey, boolean>;
export interface AdminFeatureFlag {
  key: FeatureKey;
  name: string;
  description: string;
  scope: "tenant";
  enabled: boolean;
  effectiveEnabled: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}
export interface FeatureFlagList { flags: AdminFeatureFlag[] }
export interface UpdateFeatureFlag { enabled: boolean }
