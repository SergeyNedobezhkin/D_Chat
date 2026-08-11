import { env } from "cloudflare:workers";
import { createClient, type Client } from "@libsql/client/web";
import { drizzle as drizzleD1 } from "drizzle-orm/d1";
import { drizzle as drizzleLibSql } from "drizzle-orm/libsql/web";
import { createLibSqlD1Binding } from "./libsql-d1";
import { createS3R2Binding } from "./s3-r2";
import * as schema from "./schema";

const createD1Database = (binding: D1Database) =>
  drizzleD1(binding, { schema });

type DChatDatabase = ReturnType<typeof createD1Database>;

let remoteClient: Client | null = null;
let remoteBinding: D1Database | null = null;
let remoteMediaBinding: R2Bucket | null = null;

function remoteDatabaseUrl(): string {
  return process.env.DCHAT_LIBSQL_URL?.trim() ?? "";
}

function getRemoteClient(): Client | null {
  const url = remoteDatabaseUrl();
  if (!url) return null;
  if (remoteClient) return remoteClient;

  const parsed = new URL(url);
  const isLoopback = ["localhost", "127.0.0.1", "::1"].includes(
    parsed.hostname,
  );
  if (!["libsql:", "https:"].includes(parsed.protocol) && !isLoopback) {
    throw new Error(
      "DCHAT_LIBSQL_URL must use libsql: or https: outside loopback development.",
    );
  }
  const authToken = process.env.DCHAT_LIBSQL_AUTH_TOKEN?.trim() ?? "";
  if (!authToken && !isLoopback) {
    throw new Error(
      "DCHAT_LIBSQL_AUTH_TOKEN is required for a remote persistent database.",
    );
  }

  remoteClient = createClient({
    url,
    authToken: authToken || undefined,
    intMode: "number",
    fetch,
  });
  return remoteClient;
}

export function getD1Binding(): D1Database {
  const client = getRemoteClient();
  if (client) {
    remoteBinding ??= createLibSqlD1Binding(client);
    return remoteBinding;
  }
  if (!env.DB) {
    throw new Error(
      "Cloudflare D1 binding `DB` is unavailable. Set the `d1` field in .openai/hosting.json to `DB` or let your control plane inject the real binding values before using the database."
    );
  }

  return env.DB;
}

export function getDb(): DChatDatabase {
  const client = getRemoteClient();
  if (client) {
    return drizzleLibSql(client, { schema }) as unknown as DChatDatabase;
  }
  return createD1Database(getD1Binding());
}

export function getMediaBinding(): R2Bucket {
  const endpoint = process.env.DCHAT_S3_ENDPOINT?.trim() ?? "";
  if (endpoint) {
    if (remoteMediaBinding) return remoteMediaBinding;
    const parsed = new URL(endpoint);
    const isLoopback = ["localhost", "127.0.0.1", "::1"].includes(
      parsed.hostname,
    );
    if (parsed.protocol !== "https:" && !isLoopback) {
      throw new Error("DCHAT_S3_ENDPOINT must use HTTPS outside loopback development.");
    }
    const bucket = process.env.DCHAT_S3_BUCKET?.trim() ?? "";
    const accessKeyId = process.env.DCHAT_S3_ACCESS_KEY_ID?.trim() ?? "";
    const secretAccessKey = process.env.DCHAT_S3_SECRET_ACCESS_KEY?.trim() ?? "";
    const transportEndpoint =
      process.env.DCHAT_S3_TRANSPORT_ENDPOINT?.trim() || undefined;
    if (transportEndpoint) {
      const transport = new URL(transportEndpoint);
      if (
        transport.protocol !== "http:" ||
        !["localhost", "127.0.0.1", "::1"].includes(transport.hostname)
      ) {
        throw new Error(
          "DCHAT_S3_TRANSPORT_ENDPOINT must use an HTTP loopback address.",
        );
      }
    }
    if (!bucket || !accessKeyId || !secretAccessKey) {
      throw new Error(
        "DCHAT_S3_BUCKET, DCHAT_S3_ACCESS_KEY_ID and DCHAT_S3_SECRET_ACCESS_KEY are required with DCHAT_S3_ENDPOINT.",
      );
    }
    remoteMediaBinding = createS3R2Binding({
      endpoint,
      transportEndpoint,
      bucket,
      accessKeyId,
      secretAccessKey,
      region: process.env.DCHAT_S3_REGION?.trim() || "ru-1",
    });
    return remoteMediaBinding;
  }
  if (!env.MEDIA) {
    throw new Error(
      "Cloudflare R2 binding `MEDIA` is unavailable. Configure the logical MEDIA binding before using uploads.",
    );
  }
  return env.MEDIA;
}
