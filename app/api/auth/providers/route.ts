import { apiJson } from "@/lib/server/http";
import { getAuthProviderAvailability } from "@/lib/server/oauth";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  return apiJson({ providers: getAuthProviderAvailability() });
}
