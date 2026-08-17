import { webcrypto } from "node:crypto";

const subject = argumentValue("--subject") ?? process.env.DCHAT_VAPID_SUBJECT;

if (!subject || !isValidSubject(subject)) {
  throw new Error(
    "Pass --subject mailto:ops@example.com (or an HTTPS contact URL).",
  );
}

const keyPair = await webcrypto.subtle.generateKey(
  { name: "ECDSA", namedCurve: "P-256" },
  true,
  ["sign", "verify"],
);
const [publicJwk, privateJwk] = await Promise.all([
  webcrypto.subtle.exportKey("jwk", keyPair.publicKey),
  webcrypto.subtle.exportKey("jwk", keyPair.privateKey),
]);

if (!publicJwk.x || !publicJwk.y || !privateJwk.d) {
  throw new Error("Web Crypto did not return a complete P-256 key pair.");
}

const publicKey = encodeBase64Url(
  Buffer.concat([
    Buffer.from([0x04]),
    decodeBase64Url(publicJwk.x),
    decodeBase64Url(publicJwk.y),
  ]),
);
const privateKey = encodeBase64Url(decodeBase64Url(privateJwk.d));

process.stdout.write(
  [
    `DCHAT_VAPID_SUBJECT=${subject}`,
    `DCHAT_VAPID_PUBLIC_KEY=${publicKey}`,
    `DCHAT_VAPID_PRIVATE_KEY=${privateKey}`,
    "",
  ].join("\n"),
);

function argumentValue(name) {
  const inline = process.argv.find((value) => value.startsWith(`${name}=`));
  if (inline) return inline.slice(name.length + 1).trim();
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1]?.trim() : undefined;
}

function isValidSubject(value) {
  if (value.length > 320 || /\s/u.test(value)) return false;
  if (/^mailto:[^@]+@[^@]+$/u.test(value)) return true;
  try {
    const parsed = new URL(value);
    return (
      parsed.protocol === "https:" &&
      !parsed.username &&
      !parsed.password &&
      !parsed.hash
    );
  } catch {
    return false;
  }
}

function decodeBase64Url(value) {
  return Buffer.from(value, "base64url");
}

function encodeBase64Url(value) {
  return Buffer.from(value).toString("base64url");
}
