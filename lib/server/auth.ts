import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { users, type User } from "@/db/schema";
import { ApiError } from "./http";

const USER_EMAIL_HEADER = "oai-authenticated-user-email";
const USER_FULL_NAME_HEADER = "oai-authenticated-user-full-name";
const USER_FULL_NAME_ENCODING_HEADER =
  "oai-authenticated-user-full-name-encoding";
const PERCENT_ENCODED_UTF8 = "percent-encoded-utf-8";

export type RequestIdentity = {
  email: string;
  displayName: string;
};

export function getRequestIdentity(request: Request): RequestIdentity {
  const email = request.headers
    .get(USER_EMAIL_HEADER)
    ?.trim()
    .toLocaleLowerCase("en-US");

  if (
    !email ||
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    throw new ApiError(
      401,
      "AUTH_REQUIRED",
      "An authenticated workspace identity is required.",
    );
  }

  let fullName: string | null = null;
  const encodedName = request.headers.get(USER_FULL_NAME_HEADER);
  if (
    encodedName &&
    request.headers.get(USER_FULL_NAME_ENCODING_HEADER) === PERCENT_ENCODED_UTF8
  ) {
    try {
      const decoded = decodeURIComponent(encodedName).trim();
      if (decoded && decoded.length <= 120 && !/[\u0000-\u001f\u007f]/.test(decoded)) {
        fullName = decoded;
      }
    } catch {
      // The optional display name is ignored when the forwarded value is invalid.
    }
  }

  return {
    email,
    displayName: fullName ?? email.split("@")[0] ?? email,
  };
}

export async function requireViewer(request: Request): Promise<User> {
  const identity = getRequestIdentity(request);
  const [viewer] = await getDb()
    .select()
    .from(users)
    .where(eq(users.email, identity.email))
    .limit(1);

  if (!viewer) {
    throw new ApiError(
      403,
      "NOT_PROVISIONED",
      "This workspace user has not been provisioned in D_Chat.",
    );
  }
  if (viewer.status !== "active") {
    throw new ApiError(
      403,
      "ACCOUNT_DISABLED",
      "This D_Chat account is not active.",
    );
  }

  return viewer;
}

export function requireTenantRole(
  viewer: User,
  allowed: readonly User["role"][],
): void {
  if (!allowed.includes(viewer.role)) {
    throw new ApiError(
      403,
      "ROLE_FORBIDDEN",
      "Your D_Chat role does not allow this action.",
    );
  }
}

