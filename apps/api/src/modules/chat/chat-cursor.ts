import { BadRequestException } from "@nestjs/common";

type CursorKind = "admin-chat" | "chat" | "message" | "report" | "audit" | "user";

interface CursorPayload {
  v: 1;
  kind: CursorKind;
  at: string;
  id: string;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RESOURCE_ID_PATTERN = /^[A-Za-z0-9:_-]{1,100}$/;

export function encodeCursor(
  kind: CursorKind,
  at: Date,
  id: string,
): string {
  const payload: CursorPayload = {
    v: 1,
    kind,
    at: at.toISOString(),
    id,
  };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeCursor(
  value: string,
  expectedKind: CursorKind,
): { at: Date; id: string } {
  try {
    if (value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value)) {
      throw new Error("invalid encoding");
    }
    const payload = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    ) as Partial<CursorPayload>;
    const at = new Date(payload.at ?? "");
    const validId =
      expectedKind === "report"
        ? RESOURCE_ID_PATTERN.test(payload.id ?? "")
        : UUID_PATTERN.test(payload.id ?? "");
    if (
      payload.v !== 1 ||
      payload.kind !== expectedKind ||
      !payload.id ||
      !validId ||
      Number.isNaN(at.getTime())
    ) {
      throw new Error("invalid payload");
    }
    return { at, id: payload.id };
  } catch {
    throw new BadRequestException("Invalid or expired pagination cursor");
  }
}

export function isLegacyUuidCursor(value: string): boolean {
  return UUID_PATTERN.test(value);
}
