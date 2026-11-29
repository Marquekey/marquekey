import { isIPv4 } from "node:net";

const ECDSA = { name: "ECDSA", namedCurve: "P-256" } as const;
const DAY_MS = 86_400_000;

function der(tag: number, ...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const lengthBytes: number[] = [];
  for (let rest = length; rest > 0; rest = Math.floor(rest / 256)) {
    lengthBytes.unshift(rest % 256);
  }
  const header = length < 128 ? [tag, length] : [tag, 0x80 | lengthBytes.length, ...lengthBytes];
  return Uint8Array.from([...header, ...parts.flatMap((part) => [...part])]);
}

function sequence(...parts: Uint8Array[]) {
  return der(0x30, ...parts);
}

function integer(bytes: Uint8Array) {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) {
    start++;
  }
  const trimmed = bytes.slice(start);
  return der(0x02, (trimmed[0] ?? 0) & 0x80 ? Uint8Array.from([0, ...trimmed]) : trimmed);
}

function oid(text: string) {
  const [first = 0, second = 0, ...rest] = text.split(".").map(Number);
  const bytes = [first * 40 + second];
  for (const value of rest) {
    const chunk = [value % 128];
    for (let left = Math.floor(value / 128); left > 0; left = Math.floor(left / 128)) {
      chunk.unshift(0x80 | (left % 128));
    }
    bytes.push(...chunk);
  }
  return der(0x06, Uint8Array.from(bytes));
}

function utf8(tag: number, text: string) {
  return der(tag, new TextEncoder().encode(text));
}

function time(date: Date) {
  return utf8(0x17, `${date.toISOString().slice(2, 19).replace(/[-T:]/g, "")}Z`);
}

function name(commonName: string) {
  return sequence(der(0x31, sequence(oid("2.5.4.3"), utf8(0x0c, commonName))));
}

function extension(id: string, value: Uint8Array, isCritical = false) {
  return sequence(oid(id), ...(isCritical ? [der(0x01, Uint8Array.from([0xff]))] : []), der(0x04, value));
}

function pem(label: string, bytes: Uint8Array | ArrayBuffer) {
  const base64 = Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString("base64");
  return `-----BEGIN ${label}-----\n${(base64.match(/.{1,64}/g) ?? []).join("\n")}\n-----END ${label}-----\n`;
}

interface Issuer {
  name: string;
  privateKey: CryptoKey;
  keyId?: Uint8Array;
}

export interface Validity {
  notBefore?: Date | undefined;
  notAfter?: Date | undefined;
}

async function certificate(
  subject: string,
  keys: CryptoKeyPair,
  issuer: Issuer,
  extensions: Uint8Array[],
  validity: Validity = {},
) {
  const signatureAlgorithm = sequence(oid("1.2.840.10045.4.3.2"));
  const now = Date.now();
  const tbs = sequence(
    der(0xa0, integer(Uint8Array.from([2]))),
    integer(crypto.getRandomValues(new Uint8Array(12))),
    signatureAlgorithm,
    name(issuer.name),
    sequence(time(validity.notBefore ?? new Date(now - DAY_MS)), time(validity.notAfter ?? new Date(now + DAY_MS))),
    name(subject),
    new Uint8Array(await crypto.subtle.exportKey("spki", keys.publicKey)),
    der(0xa3, sequence(...extensions)),
  );
  const raw = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, issuer.privateKey, tbs));
  const signature = sequence(integer(raw.slice(0, 32)), integer(raw.slice(32)));
  return pem("CERTIFICATE", sequence(tbs, signatureAlgorithm, der(0x03, Uint8Array.from([0, ...signature]))));
}

const BASIC_CONSTRAINTS_CA = extension("2.5.29.19", sequence(der(0x01, Uint8Array.from([0xff]))), true);

export interface Authority {
  issue: (hostname: string, options?: Validity & { names?: string[] }) => Promise<{ cert: string; key: string }>;
  intermediate: (commonName: string) => Promise<Authority & { certificate: string }>;
}

function authority(issuer: Issuer): Authority {
  return {
    async issue(hostname, options = {}) {
      const leafKeys = await crypto.subtle.generateKey(ECDSA, true, ["sign", "verify"]);
      const names = options.names ?? [hostname];
      const subjectAltName = extension(
        "2.5.29.17",
        sequence(
          ...names.map((entry) =>
            isIPv4(entry) ? der(0x87, Uint8Array.from(entry.split(".").map(Number))) : utf8(0x82, entry),
          ),
        ),
      );
      const authorityKeyId = issuer.keyId ? [extension("2.5.29.35", sequence(der(0x80, issuer.keyId)))] : [];
      return {
        cert: await certificate(hostname, leafKeys, issuer, [subjectAltName, ...authorityKeyId], options),
        key: pem("PRIVATE KEY", await crypto.subtle.exportKey("pkcs8", leafKeys.privateKey)),
      };
    },
    async intermediate(commonName) {
      const keys = await crypto.subtle.generateKey(ECDSA, true, ["sign", "verify"]);
      return {
        certificate: await certificate(commonName, keys, issuer, [BASIC_CONSTRAINTS_CA]),
        ...authority({
          name: commonName,
          privateKey: keys.privateKey,
          keyId: crypto.getRandomValues(new Uint8Array(20)),
        }),
      };
    },
  };
}

export async function createTestCa(commonName = "Test CA") {
  const keys = await crypto.subtle.generateKey(ECDSA, true, ["sign", "verify"]);
  const issuer: Issuer = {
    name: commonName,
    privateKey: keys.privateKey,
    keyId: crypto.getRandomValues(new Uint8Array(20)),
  };
  return {
    certificate: await certificate(issuer.name, keys, issuer, [BASIC_CONSTRAINTS_CA]),
    ...authority(issuer),
  };
}

export async function createSelfSignedRsaCertificate(commonName: string, notAfter: Date) {
  const algorithm = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: Uint8Array.from([1, 0, 1]) };
  const keys = await crypto.subtle.generateKey({ ...algorithm, hash: "SHA-256" }, true, ["sign", "verify"]);
  const signatureAlgorithm = sequence(oid("1.2.840.113549.1.1.11"), der(0x05));
  const tbs = sequence(
    der(0xa0, integer(Uint8Array.from([2]))),
    integer(crypto.getRandomValues(new Uint8Array(12))),
    signatureAlgorithm,
    name(commonName),
    sequence(time(new Date(notAfter.getTime() - 365 * DAY_MS)), time(notAfter)),
    name(commonName),
    new Uint8Array(await crypto.subtle.exportKey("spki", keys.publicKey)),
  );
  const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, tbs));
  return {
    certificate: pem("CERTIFICATE", sequence(tbs, signatureAlgorithm, der(0x03, Uint8Array.from([0, ...signature])))),
    privateKey: pem("PRIVATE KEY", await crypto.subtle.exportKey("pkcs8", keys.privateKey)),
  };
}
