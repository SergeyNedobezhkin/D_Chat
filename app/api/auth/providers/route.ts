import { apiJson } from "@/lib/server/http";
import { getAuthProviderAvailability } from "@/lib/server/oauth";
import { isVerificationMailConfigured } from "@/lib/server/verification-mail";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  return apiJson({ providers: getAuthProviderAvailability(), emailRegistrationAvailable: isVerificationMailConfigured() });
}
