import { createReadStream } from "node:fs";
import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DeleteObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

@Injectable()
export class MediaStorage {
  private client?: S3Client;
  private readonly bucket: string;

  constructor(config: ConfigService) {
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

  async remove(key: string) {
    await this.connection().send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
      { abortSignal: AbortSignal.timeout(15000) });
  }

  onModuleDestroy() { this.client?.destroy(); }
}
