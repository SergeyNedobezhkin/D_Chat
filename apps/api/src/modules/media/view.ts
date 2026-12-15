import type { MediaObject } from "@prisma/client";
import type { MediaView } from "@d-chat/contracts";

export function mediaView(row: MediaObject, prefix: string): MediaView {
  if (!row.chatId || row.purpose === "AVATAR") throw new Error("Chat media expected");
  return {
    id: row.id, conversationId: row.chatId, fileName: row.fileName, mimeType: row.mimeType,
    size: row.size, durationMs: row.durationMs, createdAt: row.createdAt.toISOString(),
    purpose: row.purpose === "VOICE" ? "voice" : row.purpose === "VIDEO_MESSAGE" ? "video-message" : "attachment",
    url: "/" + prefix + "/media/" + row.id,
  };
}
