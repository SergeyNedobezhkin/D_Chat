import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import type { IncomingMessage } from "node:http";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import busboy from "busboy";
import {
  BadRequestException, ForbiddenException, PayloadTooLargeException, UnsupportedMediaTypeException,
} from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";

export type Purpose = "attachment" | "voice" | "video-message";
export function recordingAccess(config: ConfigService, tenantId: string) {
  const allowed = (config.get<string>("DCHAT_MEDIA_PREVIEW_TENANT_IDS") ?? "")
    .split(",").some(id => id.trim().toLowerCase() === tenantId);
  return {
    voice: allowed && config.get<boolean>("DCHAT_VOICE_MESSAGES_ENABLED", true),
    video: allowed && config.get<boolean>("DCHAT_VIDEO_MESSAGES_ENABLED", true),
  };
}

const MiB = 1024 * 1024;
const invalid = () => new BadRequestException("INVALID_MULTIPART");
const tooLarge = () => new PayloadTooLargeException("UPLOAD_TOO_LARGE");

export async function receiveUpload(
  raw: IncomingMessage, path: string, access: ReturnType<typeof recordingAccess>,
  avatar = false,
) {
  if (!/^multipart\/form-data;/i.test(raw.headers["content-type"] ?? "")) {
    throw new UnsupportedMediaTypeException("UNSUPPORTED_MEDIA_TYPE");
  }
  let parser: ReturnType<typeof busboy>;
  try {
    parser = busboy({
      headers: raw.headers, defParamCharset: "utf8",
      limits: { fields: 2, files: 1, parts: 4, fieldSize: 64, fileSize: 100 * MiB + 1 },
    });
  } catch { throw invalid(); }

  let purpose: Purpose = "attachment";
  let durationMs: number | null = null;
  let fileName = "";
  let mimeType = "";
  let size = 0;
  let total = 0;
  let max = (avatar ? 5 : 100) * MiB;
  const fields = new Set<string>();
  const hash = createHash("sha256");
  let writing: Promise<void> | undefined;
  const abort = new AbortController();
  try {
    await new Promise<void>((resolve, reject) => {
      const bad = () => reject(invalid());
      const disconnected = () => reject(invalid());
      raw.once("error", disconnected);
      raw.once("aborted", disconnected);
      parser.once("close", () => {
        raw.off("error", disconnected);
        raw.off("aborted", disconnected);
        resolve();
      });
      parser.on("error", bad);
      parser.on("filesLimit", bad).on("fieldsLimit", bad).on("partsLimit", bad);
      parser.on("field", (key, value, info) => {
        if (avatar || fields.has(key) || info.valueTruncated || info.nameTruncated) return bad();
        fields.add(key);
        if (key === "durationMs" && /^\d{1,9}$/.test(value) && +value > 0 && +value <= 21600000) {
          durationMs = +value;
        } else if (key === "purpose" && !fileName &&
          (value === "voice" || value === "video-message" || value === "attachment")) {
          purpose = value;
          if ((value === "voice" && !access.voice) || (value === "video-message" && !access.video)) {
            return reject(new ForbiddenException("RECORDING_DISABLED"));
          }
          if (value === "voice") max = 25 * MiB;
        } else bad();
      });
      parser.on("file", (key, file, info) => {
        file.on("error", bad);
        if (key !== "file" || fileName) return bad();
        fileName = Array.from((info.filename ?? "").normalize("NFKC")
          .replace(/[\p{Cc}\\/:*?"<>|]/gu, "_").replace(/\s+/gu, " ").trim()).slice(0, 180).join("") || "attachment";
        mimeType = info.mimeType.toLowerCase();
        file.once("limit", () => reject(tooLarge()));
        writing = pipeline(file, new Transform({
          transform(chunk: Buffer, _, done) {
            size += chunk.length;
            if (size > max) {
              reject(tooLarge());
              return done(tooLarge());
            }
            hash.update(chunk);
            done(null, chunk);
          },
        }), createWriteStream(path, { flags: "wx", mode: 0o600 }), { signal: abort.signal });
        void writing.catch(reject);
      });
      // Count all wire bytes, including preamble, part headers and trailing data.
      const meter = new Transform({
        transform(chunk: Buffer, _, done) {
          total += chunk.length;
          if (total > max + (avatar ? 256 * 1024 : MiB)) {
            reject(tooLarge());
            return done(tooLarge());
          }
          done(null, chunk);
        },
      });
      meter.on("error", reject);
      abort.signal.addEventListener("abort", () => {
        raw.unpipe(meter);
        meter.destroy();
        parser.destroy();
      }, { once: true });
      raw.pipe(meter).pipe(parser);
    });
    if (!writing) throw invalid();
    await writing;
    if (!size) throw tooLarge();
    return { fileName, mimeType, size, purpose: purpose as Purpose, durationMs: durationMs as number | null,
      digest: hash.digest("hex") };
  } catch (error) {
    abort.abort();
    await writing?.catch(() => undefined);
    throw error;
  }
}
