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

export interface ProfileView extends SessionUser {
  avatarUrl: string | null;
}

export interface UpdateProfileRequest {
  displayName: string;
}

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
  role: "EMPLOYEE";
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
