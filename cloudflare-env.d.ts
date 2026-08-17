declare namespace Cloudflare {
  interface Env {
    ASSETS: Fetcher;
    DB: D1Database;
    MEDIA: R2Bucket;
    DCHAT_VAPID_SUBJECT?: string;
    DCHAT_VAPID_PUBLIC_KEY?: string;
    DCHAT_VAPID_PRIVATE_KEY?: string;
    IMAGES: {
      input(stream: ReadableStream): {
        transform(options: Record<string, unknown>): {
          output(options: {
            format: string;
            quality: number;
          }): Promise<{ response(): Response }>;
        };
      };
    };
  }
}
