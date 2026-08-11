import { AwsClient } from "aws4fetch";

type S3R2Options = {
  endpoint: string;
  transportEndpoint?: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
};

function encodeObjectKey(key: string): string {
  return key.split("/").map(encodeURIComponent).join("/");
}

function metadataHeaders(options?: R2PutOptions): Headers {
  const headers = new Headers();
  const httpMetadata = options?.httpMetadata;
  const contentType =
    httpMetadata instanceof Headers
      ? httpMetadata.get("content-type")
      : httpMetadata?.contentType;
  if (contentType) {
    headers.set("content-type", contentType);
  }
  for (const [key, value] of Object.entries(options?.customMetadata ?? {})) {
    const safeKey = key.toLowerCase().replace(/[^a-z0-9-]/g, "-");
    headers.set(`x-amz-meta-${safeKey}`, value);
  }
  return headers;
}

async function materializeUpload(value: unknown): Promise<ArrayBuffer> {
  if (value instanceof ArrayBuffer) return value;
  if (ArrayBuffer.isView(value)) {
    const copy = new Uint8Array(value.byteLength);
    copy.set(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    return copy.buffer;
  }
  if (value instanceof Blob) return value.arrayBuffer();
  if (typeof value === "string") return new TextEncoder().encode(value).buffer;
  return new Response(value as BodyInit).arrayBuffer();
}

async function sha256Hex(value: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", value));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

/**
 * Minimal R2-compatible facade over any private S3 API. DChat only needs
 * put/get/delete, including byte ranges for audio and video seeking.
 */
export function createS3R2Binding(options: S3R2Options): R2Bucket {
  const endpoint = options.endpoint.replace(/\/+$/u, "");
  const transportEndpoint = options.transportEndpoint?.replace(/\/+$/u, "");
  const bucket = encodeURIComponent(options.bucket);
  const client = new AwsClient({
    accessKeyId: options.accessKeyId,
    secretAccessKey: options.secretAccessKey,
    service: "s3",
    region: options.region,
    retries: 3,
  });
  const objectUrl = (key: string) =>
    `${endpoint}/${bucket}/${encodeObjectKey(key)}`;
  const signedFetch = async (url: string, init: RequestInit) => {
    if (!transportEndpoint) return client.fetch(url, init);
    const signed = await client.sign(url, init);
    const target = new URL(signed.url);
    const transport = new URL(transportEndpoint);
    target.protocol = transport.protocol;
    target.host = transport.host;
    const method = signed.method.toUpperCase();
    return fetch(target, {
      method,
      headers: signed.headers,
      body: method === "GET" || method === "HEAD" ? undefined : signed.body,
      redirect: "manual",
      // Required when the signed request carries a streaming upload body.
      duplex: "half",
    } as RequestInit);
  };

  const binding = {
    async put(key: string, value: unknown, putOptions?: R2PutOptions) {
      // Timeweb's Signature V4 implementation requires a real payload digest;
      // unlike AWS/R2 it rejects UNSIGNED-PAYLOAD for PutObject.
      const body = await materializeUpload(value);
      const headers = metadataHeaders(putOptions);
      headers.set("x-amz-content-sha256", await sha256Hex(body));
      const response = await signedFetch(objectUrl(key), {
        method: "PUT",
        headers,
        body,
      });
      if (!response.ok) {
        throw new Error(`S3 put failed with status ${response.status}.`);
      }
      return {
        key,
        size: Number(response.headers.get("content-length") ?? 0),
        etag: response.headers.get("etag") ?? "",
        uploaded: new Date(),
        httpEtag: response.headers.get("etag") ?? "",
        checksums: {},
        version: response.headers.get("x-amz-version-id") ?? "",
      };
    },
    async get(key: string, getOptions?: R2GetOptions) {
      const headers = new Headers();
      const range = getOptions?.range;
      if (range && "offset" in range && typeof range.offset === "number") {
        const end = range.length
          ? range.offset + range.length - 1
          : "";
        headers.set("range", `bytes=${range.offset}-${end}`);
      } else if (range && "suffix" in range) {
        headers.set("range", `bytes=-${range.suffix}`);
      }
      const response = await signedFetch(objectUrl(key), {
        method: "GET",
        headers,
      });
      if (response.status === 404) return null;
      if (!response.ok && response.status !== 206) {
        throw new Error(`S3 get failed with status ${response.status}.`);
      }
      const contentLength = Number(response.headers.get("content-length") ?? 0);
      const etag = response.headers.get("etag") ?? "";
      return {
        key,
        size: contentLength,
        etag,
        httpEtag: etag,
        uploaded: new Date(response.headers.get("last-modified") ?? Date.now()),
        checksums: {},
        version: response.headers.get("x-amz-version-id") ?? "",
        body: response.body,
        bodyUsed: response.bodyUsed,
        arrayBuffer: () => response.arrayBuffer(),
        bytes: async () => new Uint8Array(await response.arrayBuffer()),
        text: () => response.text(),
        json: () => response.json(),
        blob: () => response.blob(),
        httpMetadata: {
          contentType:
            response.headers.get("content-type") ?? "application/octet-stream",
          cacheControl: response.headers.get("cache-control") ?? undefined,
          contentDisposition:
            response.headers.get("content-disposition") ?? undefined,
          contentEncoding:
            response.headers.get("content-encoding") ?? undefined,
          contentLanguage:
            response.headers.get("content-language") ?? undefined,
        },
        customMetadata: {},
        range,
        writeHttpMetadata(target: Headers) {
          const contentType = response.headers.get("content-type");
          if (contentType) target.set("content-type", contentType);
        },
      };
    },
    async delete(keys: string | string[]) {
      const targets = Array.isArray(keys) ? keys : [keys];
      for (const key of targets) {
        const response = await signedFetch(objectUrl(key), { method: "DELETE" });
        if (!response.ok && response.status !== 404) {
          throw new Error(`S3 delete failed with status ${response.status}.`);
        }
      }
    },
  };

  return binding as unknown as R2Bucket;
}
