import { requireViewer } from "@/lib/server/auth";
import { addContact, listContacts, removeContact } from "@/lib/server/contacts";
import {
  ApiError,
  apiErrorResponse,
  apiJson,
  readJsonObject,
  requiredString,
  requireSameOriginMutation,
  requestIdFor,
} from "@/lib/server/http";
import { ensureD1Schema } from "@/lib/server/schema-init";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    const url = new URL(request.url);
    const query = url.searchParams.get("q") ?? "";
    const rawLimit = url.searchParams.get("limit");
    const limit = rawLimit === null ? 100 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new ApiError(400, "INVALID_LIMIT", "limit must be between 1 and 100.");
    }
    return apiJson({ requestId, contacts: await listContacts(viewer, query, limit) });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}

export async function POST(request: Request): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    requireSameOriginMutation(request);
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    const input = await readJsonObject(request);
    const userId = requiredString(input.userId, "userId", { min: 1, max: 100 });
    return apiJson({ requestId, contact: await addContact(viewer, userId, requestId) }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}

export async function DELETE(request: Request): Promise<Response> {
  const requestId = requestIdFor(request);
  try {
    requireSameOriginMutation(request);
    await ensureD1Schema();
    const viewer = await requireViewer(request);
    const userId = new URL(request.url).searchParams.get("userId") ?? "";
    if (!userId) throw new ApiError(400, "MISSING_FIELD", "userId is required.");
    await removeContact(viewer, userId, requestId);
    return apiJson({ requestId, removed: true });
  } catch (error) {
    return apiErrorResponse(error, requestId);
  }
}
