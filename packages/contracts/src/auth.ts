import type { CursorPage, UserRole } from "./common.js";

export interface LoginRequest {
  organizationSlug: string;
  email: string;
  password: string;
  deviceName?: string;
}

export interface RegisterRequest {
  organizationSlug?: string;
  email: string;
  displayName: string;
  password: string;
  clientNonce: string;
}

export interface RegistrationResponse {
  verification: {
    challenge: string;
    email: string;
    expiresAt: string;
    resendAfterSeconds: number;
  };
  deduplicated: boolean;
}

export interface VerifyEmailRequest {
  challenge: string;
  code: string;
}

export interface RefreshSessionRequest {
  refreshToken: string;
}

export interface LogoutRequest {
  refreshToken: string;
}

export interface SessionUser {
  id: string;
  tenantId: string;
  email: string;
  displayName: string;
  roles: UserRole[];
}

export interface ProfileDetails {
  jobTitle: string | null;
  bio: string | null;
  presenceState: "available" | "focus" | "away" | "dnd";
  statusEmoji: string | null;
  statusText: string | null;
  statusExpiresAt: string | null;
  accentColor: "sapphire" | "emerald" | "amethyst" | "coral" | "champagne";
  profileBadge: "none" | "expert" | "leader" | "creator" | "trusted";
}

export interface ProfileView extends SessionUser, ProfileDetails {
  avatarUrl: string | null;
}

export const ADMIN_USER_STATUSES = [
  "INVITED",
  "ACTIVE",
  "SUSPENDED",
  "REVOKED",
] as const;

export type AdminUserStatus = (typeof ADMIN_USER_STATUSES)[number];

export interface OAuthApproval {
  eligible: true;
  providers: ("google" | "github")[];
}

export interface AdminUserView {
  oauthApproval?: OAuthApproval;
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  roles: UserRole[];
  status: AdminUserStatus;
  lastSeenAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ListAdminUsersQuery {
  approval?: "pending";
  q?: string;
  status?: AdminUserStatus;
  role?: UserRole;
  cursor?: string;
  limit?: number;
}

export interface ListAdminUsersResponse {
  users: AdminUserView[];
  cursor: string | null;
}

export const ADMIN_USER_UPDATE_STATUSES = [
  "ACTIVE",
  "SUSPENDED",
  "REVOKED",
] as const;

export type AdminUserUpdateStatus =
  (typeof ADMIN_USER_UPDATE_STATUSES)[number];

export interface UpdateAdminUserRequest {
  approve?: "oauth";
  roles?: UserRole[];
  status?: AdminUserUpdateStatus;
}

export interface UpdateAdminUserResponse {
  user: AdminUserView;
}

export type UpdateProfileRequest = Partial<ProfileDetails & { displayName: string }>;

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresInSeconds: number;
  refreshTokenExpiresAt: string;
}

export interface AuthSessionResponse {
  user: SessionUser;
  tokens: SessionTokens;
}

export interface IssueInvitationRequest {
  email: string;
  displayName?: string;
  expiresInHours?: number;
  chatId?: string;
}

export type InvitationAcceptMode = "local" | "existing";

export interface AcceptInvitationRequest {
  token: string;
  mode?: InvitationAcceptMode;
  displayName?: string;
  password?: string;
  clientNonce: string;
}

export type InvitationStatus = "PENDING" | "ACCEPTED" | "REVOKED" | "EXPIRED";

export interface InvitationView {
  id: string;
  email: string;
  displayName: string | null;
  chatId: string | null;
  role: "EMPLOYEE" | "CUSTOMER";
  status: InvitationStatus;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface InvitationListItem extends InvitationView {
  invitedByName: string;
}

export interface ListInvitationsQuery {
  status?: InvitationStatus;
  q?: string;
  cursor?: string;
  limit?: number;
}

export type ListInvitationsResponse = CursorPage<InvitationListItem>;

export interface RevokeInvitationResponse {
  invitation: InvitationListItem;
}

export interface IssueInvitationResponse {
  invitation: InvitationView & { inviteUrl: string };
}

export interface AcceptInvitationResponse extends AuthSessionResponse {
  invitation: InvitationView;
  deduplicated: boolean;
  provisioned: boolean;
}

export interface AccessTokenClaims {
  sub: string;
  tid: string;
  sid: string;
  ver: number;
  roles: UserRole[];
  type: "access";
  iss?: string;
  aud?: string | string[];
  iat?: number;
  exp?: number;
  jti?: string;
}
