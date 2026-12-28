import { Injectable } from "@nestjs/common";
import { request } from "node:https";
import { lookup } from "node:dns";
import { BlockList } from "node:net";

// Resolve only once, inside the actual TLS connection. Keep SNI/certificate
// validation on the original hostname and never follow a provider redirect.
const reserved = new BlockList();
for (const [network, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  reserved.addSubnet(network, bits);

@Injectable()
export class PushTransport {
  async post(input: Request): Promise<Response> {
    const bytes = Buffer.from(await input.arrayBuffer());
    return new Promise((resolve, reject) => {
      const req = request(
        input.url,
        {
          method: "POST",
          headers: Object.fromEntries(input.headers),
          signal: input.signal,
          agent: false,
          family: 4,
          lookup(host, _options, done) {
            lookup(host, 4, (error, ip) => {
              if (error || reserved.check(ip))
                return done(new Error("Unavailable provider"), "", 4);
              done(null, ip, 4);
            });
          },
        },
        (res) => {
          const status = res.statusCode ?? 502;
          const retry = res.headers["retry-after"];
          res.destroy();
          if (status >= 300 && status < 400)
            return reject(new Error("Unexpected redirect"));
          resolve(
            new Response(null, {
              status,
              headers: retry ? { "retry-after": retry } : {},
            }),
          );
        },
      );
      req.on("error", reject);
      req.end(bytes);
    });
  }
}
