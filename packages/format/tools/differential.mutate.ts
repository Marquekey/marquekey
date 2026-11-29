import { createHash, sign } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import type { VectorKind } from "../conformance/types.ts";
import { decodeBase45, encodeBase45 } from "../src/base45.ts";
import { CANON_VERSION, INSTANCE_TARGET_ANCHOR, QR_PREFIX } from "../src/grammar.ts";
import { GROUP_ORDER } from "../src/keys.ts";
import { FORMAT_LIMITS } from "../src/limits.ts";
import {
  b64,
  type Corpus,
  claimsOf,
  type Input,
  parseObject,
  seal,
  signerOf,
  thumbprintOf,
  unb64,
} from "./differential.corpus.ts";
import { mutateLimits, mutateNumbers, mutateStructure, mutateUnicode } from "./differential.json.ts";
import type { Random } from "./differential.random.ts";
import { mutateBundleState, mutateRevocationState } from "./differential.state.ts";
import { ENCODINGS, forgeWithR, scalarOf, universalSignature, withScalar } from "./vectors.ed25519.ts";

export type Mutation =
  | "byte"
  | "json"
  | "number"
  | "unicode"
  | "base64"
  | "limit"
  | "ed25519"
  | "structure"
  | "splice"
  | "options"
  | "state"
  | "deflate";

type Mutator = (input: Input, random: Random, corpus: Corpus) => Input | Promise<Input>;

const SIGNATURE_TEXT_LENGTH = 86;
const QR_TEXT_MAX_LENGTH = QR_PREFIX.length + (FORMAT_LIMITS.qrCompressedBytes / 2) * 3;
const QR_INFLATE_FOR_MUTATION = 1 << 20;
const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function mutateText(text: string, random: Random): string {
  if (text.length === 0) {
    return random.pick(["A", ".", " ", "~"]);
  }
  const at = random.int(text.length);
  const variants: (() => string)[] = [
    () => {
      const index = BASE64URL.indexOf(text[at] ?? "A");
      return text.slice(0, at) + (BASE64URL[(index + 1 + random.int(63)) % 64] ?? "A") + text.slice(at + 1);
    },
    () => text.slice(0, at) + text.slice(at + 1 + random.int(4)),
    () =>
      text.slice(0, at) +
      random.pick(["~", " ", "\n", "+", "/", "=", "\u00e9", "\u00a0", ".", "\u0000", "A", "\t"]) +
      text.slice(at),
    () => text.slice(0, at),
    () => {
      const length = 1 + random.int(16);
      return text.slice(0, at) + text.slice(at, at + length).repeat(2) + text.slice(at + length);
    },
    () => text.slice(0, at) + text.slice(at).toUpperCase(),
  ];
  return random.pick(variants)();
}

function partMutation(token: string, random: Random, corpus: Corpus, mutate: (bytes: Buffer) => Buffer): string {
  const parts = token.split(".");
  if (parts.length !== 3) {
    return mutateText(token, random);
  }
  const [header = "", payload = "", signature = ""] = parts;
  const resign = random.chance(0.9) ? signerOf(corpus, token) : undefined;
  if (random.chance(0.25)) {
    return seal(b64(mutate(unb64(header))), payload, resign, signature);
  }
  return seal(header, b64(mutate(unb64(payload))), resign, signature);
}

function nonCanonicalLast(part: string, random: Random): string {
  const last = BASE64URL.indexOf(part.slice(-1));
  const spare = { 2: 16, 3: 4 }[part.length % 4] ?? 1;
  if (last === -1 || spare === 1) {
    return `${part}${random.pick(["=", "==", "A", "AA"])}`;
  }
  return part.slice(0, -1) + (BASE64URL[last + 1 + random.int(spare - 1)] ?? "A");
}

function mutateBase64(token: string, random: Random, corpus: Corpus): string {
  const parts = token.split(".");
  if (parts.length !== 3) {
    return mutateText(token, random);
  }
  const index = random.int(3);
  const part = parts[index] ?? "";
  const at = random.int(part.length + 1);
  const variants: (() => string)[] = [
    () => nonCanonicalLast(part, random),
    () => `${part}${random.pick(["=", "==", "==="])}`,
    () => part.replace(/[-_]/, (char) => (char === "-" ? "+" : "/")),
    () => part.slice(0, -1),
    () => `${part}${random.pick(["A", "AA", "AAA", "AAAA"])}`,
    () => part.slice(0, at) + random.pick([" ", "\n", "=", "+", "/", "*"]) + part.slice(at),
  ];
  parts[index] = random.pick(variants)();
  const [header = "", payload = "", signature = ""] = parts;
  return index < 2 && random.chance(0.8) ? seal(header, payload, signerOf(corpus, token), signature) : parts.join(".");
}

const SMALL_ORDER_X = [
  ENCODINGS.identity,
  ENCODINGS.identitySignBit,
  ENCODINGS.identityAboveP,
  ENCODINGS.minusOneSignBit,
  new Uint8Array(32),
  new Uint8Array(32).fill(0xff),
].map(b64);

async function mutateSignature(token: string, random: Random, corpus: Corpus): Promise<string> {
  const parts = token.split(".");
  const [header = "", payload = "", signature = ""] = parts;
  const bytes = new Uint8Array(unb64(signature));
  if (parts.length !== 3 || bytes.length !== 64) {
    return `${header}.${payload}.${b64(universalSignature())}`;
  }
  const signer = signerOf(corpus, token);
  const flipped = (at: number, mask: number) => {
    const next = new Uint8Array(bytes);
    next[at] = (next[at] ?? 0) ^ mask;
    return next;
  };
  const variants: (() => Uint8Array | Promise<Uint8Array>)[] = [
    () => withScalar(bytes, scalarOf(bytes) + GROUP_ORDER),
    () => withScalar(bytes, random.pick([GROUP_ORDER, GROUP_ORDER - 1n, 0n, 2n ** 253n - 1n])),
    () => flipped(63, random.pick([0x10, 0x20, 0x40, 0x80, 0xf0]) & ~(bytes[63] ?? 0)),
    () =>
      signer === undefined
        ? universalSignature()
        : forgeWithR({
            seed: signer.seed,
            publicKey: signer.publicKey,
            r: unb64(random.pick(SMALL_ORDER_X)),
            message: Buffer.from(`${header}.${payload}`),
          }),
    () => {
      const next = new Uint8Array(bytes);
      next.set(unb64(random.pick(SMALL_ORDER_X)), 0);
      return next;
    },
    () => universalSignature(),
    () => flipped(random.int(64), 1 << random.int(8)),
  ];
  return `${header}.${payload}.${b64(await random.pick(variants)())}`;
}

function withSmallOrderKey(token: string, random: Random, corpus: Corpus): string | undefined {
  const [header = "", payload = "", signature = ""] = token.split(".");
  const claims = parseObject(unb64(payload));
  const holder = claims?.cnf && typeof claims.cnf === "object" && !Array.isArray(claims.cnf) ? claims.cnf : claims;
  const jwk = holder?.jwk;
  if (claims === undefined || holder === undefined || typeof jwk !== "object" || jwk === null || Array.isArray(jwk)) {
    return undefined;
  }
  const x = random.pick(SMALL_ORDER_X);
  jwk.x = x;
  const headerClaims = parseObject(unb64(header));
  const nextHeader =
    headerClaims !== undefined && holder === claims && random.chance(0.8)
      ? b64(JSON.stringify({ ...headerClaims, kid: thumbprintOf(x) }))
      : header;
  return seal(nextHeader, b64(JSON.stringify(claims)), signerOf(corpus, token), signature);
}

async function mutateEd25519(token: string, random: Random, corpus: Corpus): Promise<string> {
  const swapped = random.chance(0.3) ? withSmallOrderKey(token, random, corpus) : undefined;
  if (swapped === undefined) {
    return mutateSignature(token, random, corpus);
  }
  const [header = "", payload = ""] = swapped.split(".");
  return random.chance(0.6) ? `${header}.${payload}.${b64(universalSignature())}` : swapped;
}

function mutateTokenStructure(token: string, random: Random): string {
  const parts = token.split(".");
  const variants: (() => string)[] = [
    () => parts.slice(0, 2).join("."),
    () => `${token}.${random.pick(["", "A", parts[2] ?? ""])}`,
    () => [parts[1], parts[0], parts[2]].join("."),
    () => {
      const emptied = random.int(parts.length);
      return parts.map((part, index) => (index === emptied ? "" : part)).join(".");
    },
    () => token.replace(".", random.pick(["..", ". ", "~", ""])),
    () => `${random.pick([" ", "\n", "\t", "\ufeff"])}${token}${random.pick(["", " ", "\n"])}`,
    () => token.padEnd(FORMAT_LIMITS.jwsBytes + random.pick([-1, 0, 1]), "A"),
  ];
  return random.pick(variants)();
}

function mutateSplice(token: string, random: Random, corpus: Corpus): string {
  const other = random.pick(corpus.segments);
  const parts = token.split(".");
  if (parts.length !== 3 || random.chance(0.3)) {
    return other;
  }
  const [otherHeader = "", otherPayload = ""] = other.split(".");
  const [header = "", payload = "", signature = ""] = parts;
  const signer = signerOf(corpus, token);
  return random.chance(0.5)
    ? seal(otherHeader, payload, signer, signature)
    : seal(header, otherPayload, signer, signature);
}

function padTokenTo(token: string, target: number, corpus: Corpus): string | undefined {
  const [header = "", payload = "", signature = ""] = token.split(".");
  const claims = unb64(payload).toString("utf8");
  const payloadLength = target - header.length - 2 - SIGNATURE_TEXT_LENGTH;
  if (payloadLength % 4 === 1 || !claims.endsWith("}")) {
    return undefined;
  }
  const filler = Math.floor((payloadLength * 3) / 4) - claims.length - ',"zz":""'.length;
  if (filler < 0) {
    return undefined;
  }
  const padded = `${claims.slice(0, -1)},"zz":"${"a".repeat(filler)}"}`;
  return seal(header, b64(padded), signerOf(corpus, token), signature);
}

type TokenMutator = (token: string, random: Random, corpus: Corpus) => string | Promise<string>;

const TOKEN_MUTATORS: Record<
  "byte" | "json" | "number" | "unicode" | "base64" | "limit" | "ed25519" | "structure" | "splice",
  TokenMutator
> = {
  byte: (token, random) => mutateText(token, random),
  json: (token, random, corpus) =>
    partMutation(token, random, corpus, (bytes) => Buffer.from(mutateStructure(bytes.toString("utf8"), random))),
  number: (token, random, corpus) =>
    partMutation(token, random, corpus, (bytes) => Buffer.from(mutateNumbers(bytes.toString("utf8"), random))),
  unicode: (token, random, corpus) => partMutation(token, random, corpus, (bytes) => mutateUnicode(bytes, random)),
  base64: mutateBase64,
  limit: (token, random, corpus) =>
    random.chance(0.15)
      ? (padTokenTo(token, FORMAT_LIMITS.jwsBytes + random.pick([-2, -1, 0, 1, 2]), corpus) ?? token)
      : partMutation(token, random, corpus, (bytes) => Buffer.from(mutateLimits(bytes.toString("utf8"), random))),
  ed25519: mutateEd25519,
  structure: (token, random) => mutateTokenStructure(token, random),
  splice: mutateSplice,
};
type TokenMutation = keyof typeof TOKEN_MUTATORS;
const TOKEN_MUTATIONS = Object.keys(TOKEN_MUTATORS) as TokenMutation[];

function padBundle(segments: string[], random: Random, corpus: Corpus): string {
  const withList = segments.length >= 4 ? segments : [...segments, random.pick(corpus.segments)];
  const target = FORMAT_LIMITS.bundleBytes + random.pick([-1, 0, 1, 2]);
  const fixed = withList[0]?.length ?? 0;
  const tokens = withList.slice(1);
  const share = Math.floor((target - fixed - tokens.length) / tokens.length);
  const padded = tokens.map((token, index) => {
    const goal = index === tokens.length - 1 ? target - fixed - tokens.length - share * (tokens.length - 1) : share;
    return padTokenTo(token, goal, corpus) ?? padTokenTo(token, goal - 1, corpus) ?? token;
  });
  return [withList[0], ...padded].join("~");
}

function mutateBundleStructure(bundle: string, random: Random): string {
  const segments = bundle.split("~");
  const [prefix, first, second, ...rest] = segments;
  const variants: (() => string)[] = [
    () => `${random.pick([" ", "\t", "\r\n", "\ufeff"])}${bundle}${random.pick(["", " ", "\n"])}`,
    () => segments.join(random.pick(["~~", "~ ", "."])) + random.pick(["", "~"]),
    () => random.pick(["MKB1", "mkb2", "", "mkb", "mkb1 ", "mkb0"]) + bundle.slice(4),
    () => {
      const dropped = 1 + random.int(Math.max(1, segments.length - 1));
      return segments.filter((_, index) => index !== dropped).join("~");
    },
    () => [prefix, second, first, ...rest].filter((part) => part !== undefined).join("~"),
    () => `${bundle}~${segments[1 + random.int(Math.max(1, segments.length - 1))] ?? ""}`,
    () => bundle.slice(0, random.int(bundle.length)),
  ];
  return random.pick(variants)();
}

function smallOrderChain(segments: string[], random: Random, corpus: Corpus): string | undefined {
  const certificate = segments[1];
  const leaf = segments[2];
  const swapped = certificate === undefined ? undefined : withSmallOrderKey(certificate, random, corpus);
  if (swapped === undefined || leaf === undefined) {
    return undefined;
  }
  const [header = "", payload = ""] = leaf.split(".");
  return [segments[0], swapped, `${header}.${payload}.${b64(universalSignature())}`, ...segments.slice(3)].join("~");
}

const BUNDLE_ONLY: Partial<Record<TokenMutation, (segments: string[], random: Random, corpus: Corpus) => string>> = {
  structure: (segments, random) => mutateBundleStructure(segments.join("~"), random),
  limit: padBundle,
  ed25519: (segments, random, corpus) => smallOrderChain(segments, random, corpus) ?? segments.join("~"),
  splice: (segments, random, corpus) => {
    const copy = [...segments];
    copy[1 + random.int(Math.max(1, segments.length))] = random.pick(corpus.segments);
    return copy.join("~");
  },
};
const BUNDLE_ONLY_CHANCE: Partial<Record<TokenMutation, number>> = {
  structure: 0.6,
  limit: 0.1,
  ed25519: 0.2,
  splice: 0.4,
};

function bundleMutator(mutation: TokenMutation): Mutator {
  return async (input, random, corpus) => {
    const bundle = typeof input.bundle === "string" ? input.bundle : "";
    const segments = bundle.split("~");
    const whole = BUNDLE_ONLY[mutation];
    if (whole !== undefined && random.chance(BUNDLE_ONLY_CHANCE[mutation] ?? 0)) {
      return { ...input, bundle: whole(segments, random, corpus) };
    }
    if (segments.length < 2) {
      return { ...input, bundle: mutateText(bundle, random) };
    }
    const at = 1 + random.int(segments.length - 1);
    segments[at] = await TOKEN_MUTATORS[mutation](segments[at] ?? "", random, corpus);
    return { ...input, bundle: segments.join("~") };
  };
}

function tokenMutator(mutation: TokenMutation): Mutator {
  return async (input, random, corpus) => ({
    ...input,
    token: await TOKEN_MUTATORS[mutation](typeof input.token === "string" ? input.token : "", random, corpus),
  });
}

function instantsOf(tokens: string[]): number[] {
  const out: number[] = [];
  for (const token of tokens) {
    const claims = claimsOf(token);
    for (const name of ["iat", "nbf", "exp", "cte", "pub"]) {
      const value = claims[name];
      if (typeof value === "number") {
        out.push(value);
      }
    }
    if (typeof claims.exp === "number" && typeof claims.grace === "number") {
      out.push(claims.exp + claims.grace);
    }
  }
  return out;
}

const INSTANT_OFFSETS = [
  -1, 0, 1, -300, -301, 300, 301, 600, 601, 3600, 3601, 86_400, 2_592_000, 2_592_001, 604_800, 604_801,
];
const PROBE_VALUES: unknown[] = [null, "1", 1.5, -1, [], {}, true, "", 2 ** 53, "x", [""], { a: 1 }];
const PROBE_CHANCE = 0.15;
const ROOT_LIST_VARIANTS = 3;

function instantNear(tokens: string[], random: Random, fallback: unknown): number {
  const instants = instantsOf(tokens);
  if (instants.length === 0) {
    instants.push(typeof fallback === "number" ? fallback : 0);
  }
  return random.pick(instants) + random.pick(INSTANT_OFFSETS);
}

function withProbe(choices: ((input: Input) => void)[]): Mutator {
  return (input, random) => {
    const next = structuredClone(input);
    if (random.chance(PROBE_CHANCE)) {
      next[random.pick([...Object.keys(next), "now", "state", "extra"])] = random.pick(PROBE_VALUES);
      return next;
    }
    random.pick(choices)(next);
    return next;
  };
}

function bundleOptions(input: Input, random: Random, corpus: Corpus): Input {
  const tokens = typeof input.bundle === "string" ? input.bundle.split("~").slice(1) : [];
  const leaf = claimsOf(tokens[1] ?? "");
  const certificate = claimsOf(tokens[0] ?? "");
  const roots = Array.isArray(input.roots) ? input.roots : [];
  const extra = random.pick(corpus.roots);
  return withProbe([
    (next) => {
      next.now = instantNear(tokens, random, next.now);
    },
    (next) => {
      next.product = random.pick([...corpus.products, "prod_x", ""]);
    },
    (next) => {
      next.roots = random.pick([
        [],
        [extra],
        [...roots, extra],
        roots.slice(1),
        Array(9).fill(extra),
        [...roots, ...roots],
      ]);
    },
    (next) => {
      next.leafTyp = random.pick(["license+jwt", "artifact-manifest+jwt", "brand+jwt", "x"]);
    },
    (next) => {
      next.revokedIssuers = random.pick([[], [leaf.iss], [certificate.sub], [certificate.iss], ["x", "x"]]);
    },
    (next) => {
      next.instance = random.pick([undefined, "", "lkbQF8DWS48aozkxni-jkvq3zeX1RpErRNR0QIV1otg", certificate.iss]);
    },
    (next) => {
      next[random.pick(["installed", "fromFile"])] = random.pick([true, false, undefined]);
    },
    (next) => {
      next.devRoot = random.pick([...corpus.roots, undefined]);
    },
    (next) => {
      next.state = random.pick(corpus.states);
    },
  ])(input, random, corpus) as Input;
}

const REQUEST_TYPS = [
  "activation-request+jwt",
  "refresh-request+jwt",
  "deactivation-request+jwt",
  "trial-request+jwt",
  "trial-claim+jwt",
  "issuer-request+jwt",
  "license+jwt",
];

function requestOptions(input: Input, random: Random, corpus: Corpus): Input {
  const token = typeof input.token === "string" ? input.token : "";
  const { iat, epoch } = claimsOf(token);
  const fingerprint = b64(createHash("sha256").update(token).digest());
  return withProbe([
    (next) => {
      next.now = instantNear([token], random, next.now);
    },
    (next) => {
      next.typ = random.pick(REQUEST_TYPS);
    },
    (next) => {
      next.channel = random.pick(["network", "file", "qr"]);
    },
    (next) => {
      next.mod = random.pick(["live", "test", "dev"]);
    },
    (next) => {
      next.product = random.pick([...corpus.products, "prod_x"]);
    },
    (next) => {
      next.seenHashes = random.pick([[], [fingerprint], ["x"], [fingerprint, fingerprint]]);
    },
    (next) => {
      next.activation = {
        epoch: (typeof epoch === "number" ? epoch : 1) + random.pick([-1, 0, 1]),
        lastIat: (typeof iat === "number" ? iat : 0) + random.pick([-1, 0, 1]),
      };
    },
  ])(input, random, corpus) as Input;
}

function revocationOptions(input: Input, random: Random, corpus: Corpus): Input {
  return withProbe([
    (next) => {
      next.product = random.pick([...corpus.products, "prod_x"]);
    },
    (next) => {
      next.mod = random.pick(["live", "test", "dev"]);
    },
    (next) => {
      next.roots = random.pick([[], [random.pick(corpus.roots)], corpus.roots.slice(0, ROOT_LIST_VARIANTS)]);
    },
  ])(input, random, corpus) as Input;
}

function decodeQr(text: string): string | undefined {
  try {
    if (!text.startsWith(QR_PREFIX)) {
      return undefined;
    }
    const compressed = decodeBase45(text.slice(QR_PREFIX.length));
    return inflateRawSync(compressed, { maxOutputLength: QR_INFLATE_FOR_MUTATION }).toString("utf8");
  } catch {
    return undefined;
  }
}

function encodeQr(bytes: Uint8Array): string {
  return `${QR_PREFIX}${encodeBase45(bytes)}`;
}

function mutateDeflate(token: string, random: Random): string {
  const compressed = deflateRawSync(Buffer.from(token));
  const bomb = () =>
    deflateRawSync(Buffer.alloc(FORMAT_LIMITS.qrDecompressedBytes + random.pick([-1, 0, 1, 134_464]), 65));
  const variants: (() => Uint8Array)[] = [
    () => compressed.subarray(0, Math.max(0, compressed.length - 1 - random.int(5))),
    () => Buffer.concat([compressed, Buffer.from([random.int(256)])]),
    bomb,
    () => deflateRawSync(Buffer.from(token + random.pick([" ", "=", "\n", "\u00e9", "~"]))),
    () => Buffer.from([0x01, 0x00, 0x00, 0xff, 0xff]),
    () => bomb().subarray(0, 40),
    () => Buffer.from([0x03, 0x00]),
    () => {
      const flipped = Buffer.from(compressed);
      const at = random.int(flipped.length);
      flipped[at] = (flipped[at] ?? 0) ^ (1 << random.int(8));
      return flipped;
    },
    () => Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0xff, 0xff]), compressed]),
    () => Buffer.concat([Buffer.from([0x78, 0x9c]), compressed]),
    () => deflateRawSync(Buffer.from(token), { level: 0 }),
    () => Buffer.concat([compressed, deflateRawSync(Buffer.from(token))]),
    () => Buffer.concat([bomb(), Buffer.from([0])]),
  ];
  const text = encodeQr(random.pick(variants)());
  if (random.chance(0.1)) {
    return text.padEnd(QR_TEXT_MAX_LENGTH + random.pick([-1, 0, 1, 2]), "0");
  }
  return random.chance(0.1) ? random.pick(["mkq1:", "MKQ1", "MKQ2:", " MKQ1:"]) + text.slice(QR_PREFIX.length) : text;
}

function qrText(input: Input): string {
  return typeof input.text === "string" ? input.text : "";
}

function qrTokenMutator(mutation: TokenMutation): Mutator {
  return async (input, random, corpus) => {
    const token = decodeQr(qrText(input)) ?? random.pick(corpus.requests);
    const mutated = await TOKEN_MUTATORS[mutation](token, random, corpus);
    return { ...input, text: encodeQr(deflateRawSync(Buffer.from(mutated))) };
  };
}

function canonOf(input: Input): Buffer {
  const method = String(input.method).replace(/[a-z]/g, (char) => char.toUpperCase());
  const target = String(input.target);
  const anchor = target.indexOf(INSTANCE_TARGET_ANCHOR);
  const body = createHash("sha256").update(String(input.body)).digest("hex");
  const fields = [input.license, input.jkt, input.epoch, input.timestamp, input.nonce].map(String);
  return Buffer.from(
    [CANON_VERSION, method, anchor === -1 ? target : target.slice(anchor), ...fields, body].join("\n"),
  );
}

function resignCanon(input: Input, corpus: Corpus): Input {
  const jwk = input.jwk as { x?: unknown } | undefined;
  const signer = corpus.signers.find((candidate) => candidate.x === jwk?.x);
  return signer === undefined ? input : { ...input, signature: b64(sign(null, canonOf(input), signer.key)) };
}

const CANON_TARGETS = [
  "/v1/instance/heartbeat",
  "/v1/instance/activate",
  "/v1/instance/activate/",
  "/v1/instance/revocations?x=1",
  "/v1/instance/trial/claim",
  "/v1/instance/",
  "https://licenses.example.com/v1/instance/heartbeat?a=b",
  "/V1/instance/heartbeat",
  "/v1/instance/heartbeat#x",
  "/v1/instance/heart beat",
  "/v1/instance/heartbeat?\u00e9",
  "/api/v1/instance/refresh",
  "/v1/instance//refresh",
];
const CANON_METHODS = ["get", "Post", "PO ST", "", "GET\n", "\u011eET", "\u00df", "PATCH", "post"];
const CANON_STRINGS = ["method", "target", "license", "jkt", "nonce", "body", "signature"];

type CanonEdit = (next: Input, random: Random) => void;

const CANON_EDITS: Record<"byte" | "number" | "unicode" | "limit" | "base64" | "ed25519" | "options", CanonEdit> = {
  byte: (next, random) => {
    const field = random.pick(CANON_STRINGS);
    next[field] = mutateText(String(next[field]), random);
  },
  number: (next, random) => {
    const field = random.pick(["epoch", "timestamp"]);
    const value = typeof next[field] === "number" ? (next[field] as number) : 0;
    next[field] = random.pick([0, -1, 1.5, 2 ** 53, 2 ** 53 - 1, value + 1, value - 1, value + 301, "1"]);
  },
  unicode: (next, random) => {
    next.body = mutateUnicode(Buffer.from(String(next.body)), random).toString("utf8");
  },
  limit: (next, random) => {
    const field = random.pick(["license", "nonce", "jkt", "body", "target"]);
    next[field] = `${String(next[field])}${"a".repeat(random.pick([1, 2, 21, 64, 128, 1024]))}`;
  },
  base64: (next, random) => {
    const field = random.pick(["jkt", "nonce", "signature"]);
    next[field] = nonCanonicalLast(String(next[field]), random);
  },
  ed25519: (next, random) => {
    if (random.chance(0.5)) {
      const x = random.pick(SMALL_ORDER_X);
      next.jwk = { kty: "OKP", crv: "Ed25519", x };
      next.jkt = thumbprintOf(x);
      next.signature = b64(universalSignature());
      return;
    }
    const signature = new Uint8Array(unb64(String(next.signature)));
    next.signature = signature.length === 64 ? b64(withScalar(signature, scalarOf(signature) + GROUP_ORDER)) : "";
  },
  options: (next, random) => {
    if (random.chance(0.5)) {
      next.method = random.pick(CANON_METHODS);
    } else {
      next.target = random.pick(CANON_TARGETS);
    }
  },
};

function canonMutator(mutation: keyof typeof CANON_EDITS): Mutator {
  return (input, random, corpus) => {
    const next = { ...input };
    CANON_EDITS[mutation](next, random);
    const keepSignature = mutation === "ed25519" || mutation === "base64" || random.chance(0.3);
    return keepSignature ? next : resignCanon(next, corpus);
  };
}

function each<Name extends string>(names: readonly Name[], make: (name: Name) => Mutator): Record<Name, Mutator> {
  return Object.fromEntries(names.map((name) => [name, make(name)])) as Record<Name, Mutator>;
}

const MUTATORS: Record<VectorKind, Partial<Record<Mutation, Mutator>>> = {
  bundle: { ...each(TOKEN_MUTATIONS, bundleMutator), options: bundleOptions, state: mutateBundleState },
  request: { ...each(TOKEN_MUTATIONS, tokenMutator), options: requestOptions },
  revocation: { ...each(TOKEN_MUTATIONS, tokenMutator), options: revocationOptions, state: mutateRevocationState },
  qr: {
    ...each(TOKEN_MUTATIONS, qrTokenMutator),
    byte: (input, random) => ({ ...input, text: mutateText(qrText(input), random) }),
    deflate: (input, random, corpus) => ({
      ...input,
      text: mutateDeflate(decodeQr(qrText(input)) ?? random.pick(corpus.requests), random),
    }),
    options: (input, random) => ({
      ...input,
      text: random.pick([...PROBE_VALUES, encodeQr(new Uint8Array()), QR_PREFIX]),
    }),
  },
  canon: each(Object.keys(CANON_EDITS) as (keyof typeof CANON_EDITS)[], canonMutator),
};

export function mutationsFor(kind: VectorKind): Mutation[] {
  return Object.keys(MUTATORS[kind]) as Mutation[];
}

export async function applyMutation(
  kind: VectorKind,
  input: Input,
  mutation: Mutation,
  random: Random,
  corpus: Corpus,
): Promise<Input> {
  const mutator = MUTATORS[kind][mutation];
  if (mutator === undefined) {
    throw new Error(`differential: no ${mutation} mutation for ${kind}`);
  }
  return mutator(input, random, corpus);
}
