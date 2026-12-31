import { PrismaService } from "../../database/prisma.service";
import { Readable } from "node:stream";
import { createReadStream } from "node:fs";
import { Injectable, Logger, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, S3ServiceException, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

@Injectable()
export class MediaStorage {
  private client?: S3Client;
  private readonly bucket: string;

  constructor(config: ConfigService, private readonly prisma: PrismaService) {
    const endpoint = config.get<string>("DCHAT_S3_ENDPOINT");
    this.bucket = config.get<string>("DCHAT_S3_BUCKET") ?? "";
    const accessKeyId = config.get<string>("DCHAT_S3_ACCESS_KEY_ID");
    const secretAccessKey = config.get<string>("DCHAT_S3_SECRET_ACCESS_KEY");
    if (endpoint && this.bucket && accessKeyId && secretAccessKey) {
      this.client = new S3Client({
        endpoint, region: config.get<string>("DCHAT_S3_REGION") || "ru-1",
        credentials: { accessKeyId, secretAccessKey }, forcePathStyle: true,
        requestChecksumCalculation: "WHEN_REQUIRED",
      });
    }
  }

  private connection() {
    if (!this.client) throw new ServiceUnavailableException("MEDIA_STORAGE_UNAVAILABLE");
    return this.client;
  }

  async put(key: string, path: string, file: { size: number; mimeType: string; digest: string }) {
    const client = this.connection();
    const stream = createReadStream(path);
    try {
      const command = new PutObjectCommand({
        Bucket: this.bucket, Key: key, Body: stream,
        ContentLength: file.size, ContentType: file.mimeType,
      });
      // Timeweb requires the digest of the payload, including for streaming PUT.
      command.middlewareStack.add(next => async args => {
        (args.request as { headers: Record<string, string> }).headers["x-amz-content-sha256"] = file.digest;
        return next(args);
      }, { step: "build" });
      await client.send(command, { abortSignal: AbortSignal.timeout(120000) });
    } catch {
      throw new ServiceUnavailableException("MEDIA_STORAGE_UNAVAILABLE");
    } finally { stream.destroy(); }
  }

  async copy(source: string, key: string) {
    try {
      await this.connection().send(new CopyObjectCommand({
        Bucket: this.bucket, Key: key,
        CopySource: [this.bucket, ...source.split("/")].map(encodeURIComponent).join("/"),
      }), { abortSignal: AbortSignal.timeout(120000) });
    } catch { throw new ServiceUnavailableException("MEDIA_STORAGE_UNAVAILABLE"); }
  }

  async compensate(key: string) {
    try {
      if (await this.prisma.mediaObject.findUnique({ where: { objectKey: key }, select: { id: true } })) return;
      await this.remove(key);
    } catch { Logger.error("Media reconciliation required", "MediaStorage"); }
  }

  async get(key: string, length: number, range?: { first: number; last: number }, signal?: AbortSignal) {
    try {
      const result = await this.connection().send(new GetObjectCommand({
        Bucket: this.bucket, Key: key, Range: range && "bytes=" + range.first + "-" + range.last,
      }), { abortSignal: signal ?? AbortSignal.timeout(120000) });
      if (!(result.Body instanceof Readable) || result.ContentLength !== length ||
          (range && !result.ContentRange?.startsWith("bytes " + range.first + "-" + range.last + "/"))) {
        if (result.Body instanceof Readable) result.Body.destroy();
        throw new ServiceUnavailableException();
      }
      return result.Body;
    } catch (error) {
      if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404) {
        throw new NotFoundException("MEDIA_NOT_FOUND");
      }
      throw new ServiceUnavailableException("MEDIA_STORAGE_UNAVAILABLE");
    }
  }

  async remove(key: string) {
    await this.connection().send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
      { abortSignal: AbortSignal.timeout(15000) });
    await this.prisma.mediaCleanup.deleteMany({ where: { objectKey: key } });
  }

  private timer?: NodeJS.Timeout;
  private running = false;

  onModuleInit() {
    if (this.client) {
      this.timer = setInterval(() => void this.retryCleanup(), 15000);
      this.timer.unref();
    }
  }

  private async retryCleanup() {
    if (this.running) return;
    this.running = true;
    try {
      const tasks = await this.prisma.$queryRaw<{objectKey: string}[]>`
        UPDATE "MediaCleanup" SET "retryAt" = CURRENT_TIMESTAMP + interval '1 minute'
        WHERE "objectKey" IN (SELECT "objectKey" FROM "MediaCleanup"
          WHERE "retryAt" <= CURRENT_TIMESTAMP ORDER BY "retryAt" LIMIT 10 FOR UPDATE SKIP LOCKED)
        RETURNING "objectKey"`;
      await Promise.all(tasks.map(async task => {
        try { await this.remove(task.objectKey); }
        catch { Logger.warn("Media cleanup deferred", "MediaStorage"); }
      }));
    } catch { Logger.error("Media cleanup queue unavailable", "MediaStorage"); }
    finally { this.running = false; }
  }

  onModuleDestroy() { clearInterval(this.timer); this.client?.destroy(); }
}
