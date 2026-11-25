import type { UserRole } from "./common.js";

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
