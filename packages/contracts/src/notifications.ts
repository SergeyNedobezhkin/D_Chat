export interface NotificationPreferences {
  pushEnabled: boolean;
  messageNotifications: boolean;
  callNotifications: boolean;
  showPreviews: boolean;
  soundEnabled: boolean;
  updatedAt: string | null;
}

export interface UpdateNotificationPreferencesRequest {
  pushEnabled?: boolean;
  messageNotifications?: boolean;
  callNotifications?: boolean;
  showPreviews?: boolean;
  soundEnabled?: boolean;
}

export interface NotificationPreferencesResponse {
  preferences: NotificationPreferences;
}

export interface PushDeviceView {
  id: string;
  expirationTime: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface PushSubscriptionsResponse {
  webPush: { configured: boolean; publicKey: string | null };
  subscriptions: PushDeviceView[];
}
