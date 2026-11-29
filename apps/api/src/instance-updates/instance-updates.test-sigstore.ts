import { createHash, generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { SIGNER_ISSUER } from "@marquekey/contracts/release-manifest";
import type { ReleaseTrust } from "../infra/context.ts";

function length(size: number): Buffer {
  if (size < 0x80) {
    return Buffer.from([size]);
  }
  const bytes: number[] = [];
  for (let rest = size; rest > 0; rest >>= 8) {
    bytes.unshift(rest & 0xff);
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

const tlv = (tag: number, ...content: Buffer[]) => {
  const body = Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
};
const sequence = (...items: Buffer[]) => tlv(0x30, ...items);
const set = (...items: Buffer[]) => tlv(0x31, ...items);
const integer = (value: number) => tlv(0x02, Buffer.from([value]));
const octets = (value: Buffer) => tlv(0x04, value);
const utf8 = (value: string) => tlv(0x0c, Buffer.from(value, "utf8"));
const bitString = (value: Buffer) => tlv(0x03, Buffer.from([0]), value);
const explicit = (index: number, content: Buffer) => tlv(0xa0 + index, content);
const bool = (value: boolean) => tlv(0x01, Buffer.from([value ? 0xff : 0]));

function oid(dotted: string): Buffer {
  const [first = 0, second = 0, ...rest] = dotted.split(".").map(Number);
  const bytes = [first * 40 + second];
  for (const part of rest) {
    const chunk: number[] = [part & 0x7f];
    for (let value = part >> 7; value > 0; value >>= 7) {
      chunk.unshift((value & 0x7f) | 0x80);
    }
    bytes.push(...chunk);
  }
  return tlv(0x06, Buffer.from(bytes));
}

function generalizedTime(date: Date): Buffer {
  const text = `${date.toISOString().replace(/[-:T]/g, "").slice(0, 14)}Z`;
  return tlv(0x18, Buffer.from(text, "ascii"));
}

const ECDSA_SHA256 = sequence(oid("1.2.840.10045.4.3.2"));
const name = (common: string) => sequence(set(sequence(oid("2.5.4.3"), utf8(common))));
const extension = (id: string, value: Buffer, critical = false) =>
  sequence(oid(id), ...(critical ? [bool(true)] : []), octets(value));
const keyId = (key: KeyObject) =>
  createHash("sha1")
    .update(key.export({ type: "spki", format: "der" }))
    .digest();

interface Certificate {
  der: Buffer;
  privateKey: KeyObject;
  publicKey: KeyObject;
}

function certificate(input: {
  serial: number;
  subject: string;
  issuer: string;
  publicKey: KeyObject;
  signingKey: KeyObject;
  authorityKey: KeyObject;
  notBefore: Date;
  notAfter: Date;
  extensions: Buffer[];
}): Buffer {
  const tbs = sequence(
    explicit(0, integer(2)),
    integer(input.serial),
    ECDSA_SHA256,
    name(input.issuer),
    sequence(generalizedTime(input.notBefore), generalizedTime(input.notAfter)),
    name(input.subject),
    input.publicKey.export({ type: "spki", format: "der" }),
    explicit(
      3,
      sequence(
        extension("2.5.29.14", octets(keyId(input.publicKey))),
        extension("2.5.29.35", sequence(tlv(0x80, keyId(input.authorityKey)))),
        ...input.extensions,
      ),
    ),
  );
  return sequence(tbs, ECDSA_SHA256, bitString(sign("sha256", tbs, input.signingKey)));
}

function canonical(value: Record<string, unknown>): string {
  return JSON.stringify(
    Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, value[key]]),
    ),
  );
}

export interface SignOptions {
  identity: string;
  issuer?: string;
  at?: Date;
}

export class TestSigstore {
  private readonly root: Certificate;
  private readonly tlog = generateKeyPairSync("ec", { namedCurve: "P-256" });
  private serial = 2;

  private readonly validFrom: Date;

  constructor(validFrom = new Date("2020-01-01T00:00:00Z")) {
    this.validFrom = validFrom;
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    this.root = {
      privateKey,
      publicKey,
      der: certificate({
        serial: 1,
        subject: "test-sigstore-root",
        issuer: "test-sigstore-root",
        publicKey,
        signingKey: privateKey,
        authorityKey: publicKey,
        notBefore: validFrom,
        notAfter: new Date("2099-01-01T00:00:00Z"),
        extensions: [
          extension("2.5.29.19", sequence(bool(true)), true),
          extension("2.5.29.15", bitString(Buffer.from([0x06])), true),
        ],
      }),
    };
  }

  get trust(): ReleaseTrust {
    const tlogKey = this.tlog.publicKey.export({ type: "spki", format: "der" });
    const logId = createHash("sha256").update(tlogKey).digest();
    return {
      ctlogThreshold: 0,
      trustedRoot: {
        mediaType: "application/vnd.dev.sigstore.trustedroot+json;version=0.1",
        tlogs: [
          {
            baseUrl: "https://rekor.example.test",
            hashAlgorithm: "SHA2_256",
            publicKey: {
              rawBytes: tlogKey.toString("base64"),
              keyDetails: "PKIX_ECDSA_P256_SHA_256",
              validFor: { start: this.validFrom.toISOString() },
            },
            logId: { keyId: logId.toString("base64") },
          },
        ],
        certificateAuthorities: [
          {
            subject: { organization: "test", commonName: "test-sigstore-root" },
            uri: "https://fulcio.example.test",
            certChain: { certificates: [{ rawBytes: this.root.der.toString("base64") }] },
            validFor: { start: this.validFrom.toISOString() },
          },
        ],
        ctlogs: [],
        timestampAuthorities: [],
      },
    };
  }

  sign(artifact: Uint8Array | string, options: SignOptions): string {
    const at = options.at ?? new Date();
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const leaf = certificate({
      serial: this.serial++,
      subject: "",
      issuer: "test-sigstore-root",
      publicKey,
      signingKey: this.root.privateKey,
      authorityKey: this.root.publicKey,
      notBefore: new Date(at.getTime() - 60_000),
      notAfter: new Date(at.getTime() + 600_000),
      extensions: [
        extension("2.5.29.15", bitString(Buffer.from([0x80])), true),
        extension("2.5.29.17", sequence(tlv(0x86, Buffer.from(options.identity, "utf8"))), true),
        extension("1.3.6.1.4.1.57264.1.1", Buffer.from(options.issuer ?? SIGNER_ISSUER, "ascii")),
        extension("1.3.6.1.4.1.57264.1.8", utf8(options.issuer ?? SIGNER_ISSUER)),
      ],
    });
    const bytes = typeof artifact === "string" ? Buffer.from(artifact) : Buffer.from(artifact);
    const digest = createHash("sha256").update(bytes).digest();
    const signature = sign("sha256", bytes, privateKey);
    const body = Buffer.from(
      JSON.stringify({
        apiVersion: "0.0.1",
        kind: "hashedrekord",
        spec: {
          data: { hash: { algorithm: "sha256", value: digest.toString("hex") } },
          signature: {
            content: signature.toString("base64"),
            publicKey: { content: Buffer.from(pem(leaf)).toString("base64") },
          },
        },
      }),
    );
    const tlogKey = this.tlog.publicKey.export({ type: "spki", format: "der" });
    const logId = createHash("sha256").update(tlogKey).digest();
    const integratedTime = Math.floor(at.getTime() / 1000);
    const logIndex = 0;
    const rootHash = createHash("sha256")
      .update(Buffer.concat([Buffer.from([0]), body]))
      .digest();
    const note = `rekor.example.test - 1\n1\n${rootHash.toString("base64")}\n`;
    const noteSignature = Buffer.concat([
      logId.subarray(0, 4),
      sign("sha256", Buffer.from(note), this.tlog.privateKey),
    ]);
    const payload = canonical({
      body: body.toString("base64"),
      integratedTime,
      logID: logId.toString("hex"),
      logIndex,
    });
    const set = sign("sha256", Buffer.from(payload), this.tlog.privateKey);
    return JSON.stringify({
      mediaType: "application/vnd.dev.sigstore.bundle.v0.3+json",
      verificationMaterial: {
        certificate: { rawBytes: leaf.toString("base64") },
        tlogEntries: [
          {
            logIndex: String(logIndex),
            logId: { keyId: logId.toString("base64") },
            kindVersion: { kind: "hashedrekord", version: "0.0.1" },
            integratedTime: String(integratedTime),
            inclusionPromise: { signedEntryTimestamp: set.toString("base64") },
            inclusionProof: {
              logIndex: String(logIndex),
              rootHash: rootHash.toString("base64"),
              treeSize: "1",
              hashes: [],
              checkpoint: { envelope: `${note}\n\u2014 rekor.example.test ${noteSignature.toString("base64")}\n` },
            },
            canonicalizedBody: body.toString("base64"),
          },
        ],
      },
      messageSignature: {
        messageDigest: { algorithm: "SHA2_256", digest: digest.toString("base64") },
        signature: signature.toString("base64"),
      },
    });
  }
}

function pem(der: Buffer): string {
  const lines = der.toString("base64").match(/.{1,64}/g) ?? [];
  return `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----\n`;
}
