import { createConnection } from "node:net";
import { once } from "node:events";
import type { Readable } from "node:stream";
import type { MediaObject } from "@prisma/client";

export const readable = { status: "AVAILABLE", scanStatus: "CLEAN", copyUntil: null } as const;

export function isReadable(row?: MediaObject | null): row is MediaObject {
  return row?.status === readable.status && row.scanStatus === readable.scanStatus && row.copyUntil === null;
}

function invalid(): never { throw Error("AV unavailable"); }

export function verdict(reply: string) {
  if (reply === "stream: OK\0") return "CLEAN";
  if (/^stream: [\x20-\x7e]{1,400} FOUND\0$/.test(reply)) return "INFECTED";
  return invalid();
}

export function signatureVersion(reply: string) {
  const match = /^ClamAV 1\.5\.5\/(\d{5,6})\/[ -~]{10,80}\0$/.exec(reply);
  if (!match || Number(match[1]) < 28210) return invalid();
  return Number(match[1]);
}

async function exchange(signal: AbortSignal, input?: { body: Readable; size: number }) {
  const host = process.env.DCHAT_AV_HOST;
  const port = Number(process.env.DCHAT_AV_PORT);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return invalid();
  const socket = createConnection({ host, port, signal });
  socket.setTimeout(5000, () => socket.destroy(Error("AV timeout")));
  let response = "";
  let sent = !input;
  const result = (async () => {
    for await (const chunk of socket) {
      if (!sent || response.length + chunk.length > 512) return invalid();
      response += chunk.toString("latin1");
    }
    return response;
  })();
  try {
    const write = async (data: Buffer | string) => {
      if (!socket.write(data)) await once(socket, "drain", { signal });
    };
    const send = async () => {
      await write(input ? "zINSTREAM\0" : "zVERSION\0");
      if (!input) return;
      let total = 0;
      for await (const chunk of input.body) {
        total += chunk.length;
        if (!chunk.length || total > input.size) return invalid();
        const header = Buffer.alloc(4);
        header.writeUInt32BE(chunk.length);
        await write(header);
        await write(chunk);
      }
      if (total !== input.size) return invalid();
      sent = true;
      await write(Buffer.alloc(4));
    };
    return (await Promise.all([result, send()]))[0];
  } finally { socket.destroy(); }
}

export async function ready(signal = AbortSignal.timeout(4000)) {
  return signatureVersion(await exchange(signal));
}

export async function inspect(row: Pick<MediaObject, "size" | "purpose">, body: Readable, signal: AbortSignal) {
  const abort = () => body.destroy(Error("AV timeout"));
  signal.addEventListener("abort", abort, { once: true });
  try {
    const limit = { AVATAR: 5, ATTACHMENT: 100, VOICE: 25, VIDEO_MESSAGE: 100 }[row.purpose];
    if (signal.aborted || row.size < 1 || row.size > limit * 1024 * 1024) return invalid();
    return verdict(await exchange(signal, { body, size: row.size }));
  } finally {
    signal.removeEventListener("abort", abort);
    body.destroy();
  }
}
