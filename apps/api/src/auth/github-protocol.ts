function invalid(): never {
  throw new Error("GitHub response rejected");
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

export function githubProfile(value: unknown, emails: unknown) {
  const { id, name, login } = record(value);
  if (typeof id !== "string" && !Number.isSafeInteger(id)) invalid();
  const sub = String(id);
  if (!/^[1-9]\d{0,254}$/.test(sub) || !Array.isArray(emails)) invalid();
  let selected: string | undefined;
  for (const item of emails) {
    const { email, verified, primary } = record(item);
    if (verified !== true || typeof email !== "string" || email.length > 320) continue;
    const normalized = email.trim().toLowerCase();
    if (normalized.length > 320 || !/^[^\s@\p{Cc}]+@[^\s@\p{Cc}]+\.[^\s@\p{Cc}]+$/u.test(normalized)) continue;
    if (!selected || primary === true) selected = normalized;
    if (primary === true) break;
  }
  if (!selected) invalid();
  const label = [name, login].find((s): s is string => typeof s === "string" && !!s.trim());
  const displayName = label?.replace(/\p{Cc}/gu, " ").trim() || selected.split("@")[0]!;
  return { sub, email: selected, displayName: [...displayName].slice(0, 160).join("") };
}

async function readJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) invalid();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    if (response.status !== 200 || !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) invalid();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 65536) invalid();
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    invalid();
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

export async function exchangeGitHub(
  config: { id: string; secret: string; callback: string },
  code: string,
  verifier: string,
) {
  const signal = AbortSignal.timeout(8000);
  const request = async (endpoint: string, init: RequestInit) =>
    readJson(await fetch(endpoint, { ...init, signal, redirect: "error" }));
  const token = record(await request("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.id,
      client_secret: config.secret,
      code,
      redirect_uri: config.callback,
      code_verifier: verifier,
    }),
  }));
  const access = token.access_token;
  if ("error" in token || typeof access !== "string" || access.length > 4096 ||
      !/^[\w.~+/-]+=*$/.test(access) || typeof token.token_type !== "string" ||
      token.token_type.toLowerCase() !== "bearer") invalid();
  const headers = {
    accept: "application/vnd.github+json",
    authorization: "Bearer " + access,
    "x-github-api-version": "2022-11-28",
    "user-agent": "D-Chat",
  };
  const profile = await request("https://api.github.com/user", { headers });
  const emails = await request("https://api.github.com/user/emails", { headers });
  return githubProfile(profile, emails);
}
