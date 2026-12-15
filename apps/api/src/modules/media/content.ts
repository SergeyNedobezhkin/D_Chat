import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import { UnsupportedMediaTypeException } from "@nestjs/common";
import { fileTypeFromFile } from "file-type";
import { FilePathSource, Input, MP3, MP4, OGG, QTFF, WAVE, WEBM } from "mediabunny";
import type { Purpose } from "./receive-upload";

const legacy: Record<string, string[]> = {
  "application/msword": ["WordDocument"],
  "application/vnd.ms-excel": ["Workbook", "Book"],
  "application/vnd.ms-powerpoint": ["PowerPoint Document"],
};

// Inspect directory entries in the first CFB directory sector, not the extension.
async function legacyMatches(path: string, names: string[]) {
  const file = await open(path, "r");
  try {
    const header = Buffer.alloc(512);
    if ((await file.read(header, 0, 512, 0)).bytesRead !== 512) return false;
    const shift = header.readUInt16LE(30);
    if (shift !== 9 && shift !== 12) return false;
    const sector = Buffer.alloc(1 << shift);
    const offset = (header.readUInt32LE(48) + 1) * sector.length;
    if ((await file.read(sector, 0, sector.length, offset)).bytesRead !== sector.length) return false;
    for (let i = 0; i < sector.length; i += 128) {
      const length = sector.readUInt16LE(i + 64);
      if (sector[i + 66] === 2 && length >= 4 && length <= 64 &&
          names.includes(sector.toString("utf16le", i, i + length - 2))) return true;
    }
    return false;
  } finally { await file.close(); }
}

async function matches(path: string, mime: string) {
  if (mime.startsWith("audio/") || mime.startsWith("video/")) {
    const input = new Input({ source: new FilePathSource(path), formats: [WEBM, MP4, QTFF, WAVE, MP3, OGG] });
    try {
      const format = await input.getFormat();
      const tracks = await input.getTracks();
      const video = tracks.some(track => track.isVideoTrack());
      if (!video && !tracks.some(track => track.isAudioTrack())) return false;
      const container = format === WEBM ? "webm" : format === MP4 ? "mp4" : format === QTFF ? "quicktime"
        : format === WAVE ? "wav" : format === MP3 ? "mpeg" : format === OGG ? "ogg" : "";
      return mime === (video ? "video/" : "audio/") + container;
    } finally { input.dispose(); }
  }
  const detected = await fileTypeFromFile(path);
  if (mime === "text/plain" || mime === "text/csv") {
    if (detected) return false;
    const decoder = new TextDecoder("utf-8", { fatal: true });
    for await (const chunk of createReadStream(path)) {
      if (/\p{Cc}/u.test(decoder.decode(chunk, { stream: true }).replace(/[\t\r\n]/g, ""))) return false;
    }
    decoder.decode();
    return true;
  }
  const names = legacy[mime];
  if (names) return detected?.ext === "cfb" && legacyMatches(path, names);
  return detected?.mime === mime;
}

export async function verifyContent(path: string, purpose: Purpose, mime: string) {
  if (!MIME_RULES[purpose].allowed.has(mime) || !(await matches(path, mime).catch(() => false))) {
    throw new UnsupportedMediaTypeException("MEDIA_TYPE_FORBIDDEN");
  }
}

const MIME_RULES: Record<
  Purpose,
  { allowed: ReadonlySet<string>; maxBytes: number }
> = {
  voice: {
    allowed: new Set([
      "audio/webm",
      "audio/ogg",
      "audio/mpeg",
      "audio/mp4",
      "audio/wav",
    ]),
    maxBytes: 25 * 1024 * 1024,
  },
  "video-message": {
    allowed: new Set(["video/webm", "video/mp4", "video/quicktime"]),
    maxBytes: 100 * 1024 * 1024,
  },
  attachment: {
    allowed: new Set([
      "image/jpeg",
      "image/png",
      "image/webp",
      "image/gif",
      "application/pdf",
      "application/msword",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/vnd.ms-excel",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "application/vnd.ms-powerpoint",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "text/plain",
      "text/csv",
      "audio/webm",
      "audio/ogg",
      "audio/mpeg",
      "audio/mp4",
      "video/webm",
      "video/mp4",
    ]),
    maxBytes: 100 * 1024 * 1024,
  },
};
