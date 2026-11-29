import { createHash } from "node:crypto";
import type { VectorKind } from "../conformance/types.ts";
import {
  COMPOSITE_ALGORITHM,
  COMPOSITE_BYTES,
  COMPOSITE_LENGTHS,
  GROUP_ORDER,
  SIGNATURE_DOMAINS,
  type SignatureDomain,
} from "../src/composite.ts";
import { CANON_VERSION, INSTANCE_TARGET_ANCHOR } from "../src/grammar.ts";
import { FORMAT_LIMITS } from "../src/limits.ts";
import {
  b64,
  type Corpus,
  claimsOf,
  type Input,
  parseObject,
  seal,
  signerOf,
  signWith,
  thumbprintOf,
  unb64,
} from "./differential.corpus.ts";
import { mutateLimits, mutateNumbers, mutateStructure, mutateUnicode } from "./differential.json.ts";
import type { Random } from "./differential.random.ts";
import { mutateBundleState, mutateRevocationState } from "./differential.state.ts";
import { ENCODINGS, forgeWithR, scalarOf, universalSignature, withScalar } from "./vectors.ed25519.ts";
import { concatBytes, prefixedMessage, signComposite } from "./vectors.signer.ts";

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
  | "state";

type Mutator = (input: Input, random: Random, corpus: Corpus) => Input | Promise<Input>;

const SIGNATURE_TEXT_LENGTH = COMPOSITE_LENGTHS.signature;
const MLDSA_SIGNATURE_BYTES = 3309;
const MLDSA_PUBLIC_KEY_BYTES = 1952;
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

function mldsaHalfOf(signature: string): Uint8Array {
  const bytes = new Uint8Array(unb64(signature));
  return bytes.length === COMPOSITE_BYTES.signature
    ? bytes.subarray(0, MLDSA_SIGNATURE_BYTES)
    : new Uint8Array(MLDSA_SIGNATURE_BYTES);
}

function withUniversalEd25519(signature: string): string {
  return b64(concatBytes(mldsaHalfOf(signature), universalSignature()));
}

async function mutateSignature(token: string, random: Random, corpus: Corpus): Promise<string> {
  const parts = token.split(".");
  const [header = "", payload = "", signature = ""] = parts;
  const composite = new Uint8Array(unb64(signature));
  if (parts.length !== 3 || composite.length !== COMPOSITE_BYTES.signature) {
    return `${header}.${payload}.${withUniversalEd25519(signature)}`;
  }
  const mldsa = composite.subarray(0, MLDSA_SIGNATURE_BYTES);
  const bytes = composite.subarray(MLDSA_SIGNATURE_BYTES);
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
            seed: signer.composite.ed25519Seed,
            publicKey: signer.composite.ed25519PublicKey,
            r: unb64(random.pick(SMALL_ORDER_X)),
            message: prefixedMessage("jws:v1", Buffer.from(`${header}.${payload}`)),
          }),
    () => {
      const next = new Uint8Array(bytes);
      next.set(unb64(random.pick(SMALL_ORDER_X)), 0);
      return next;
    },
    () => universalSignature(),
    () => flipped(random.int(64), 1 << random.int(8)),
  ];
  return `${header}.${payload}.${b64(concatBytes(mldsa, await random.pick(variants)()))}`;
}

function withSmallOrderHalf(pub: string, x: string): string {
  const bytes = new Uint8Array(unb64(pub));
  const mldsa = bytes.length === COMPOSITE_BYTES.publicKey ? bytes.subarray(0, MLDSA_PUBLIC_KEY_BYTES) : bytes;
  return b64(concatBytes(mldsa, unb64(x)));
}

function withSmallOrderKey(token: string, random: Random, corpus: Corpus): string | undefined {
  const [header = "", payload = "", signature = ""] = token.split(".");
  const claims = parseObject(unb64(payload));
  const holder = claims?.cnf && typeof claims.cnf === "object" && !Array.isArray(claims.cnf) ? claims.cnf : claims;
  const jwk = holder?.jwk;
  if (claims === undefined || holder === undefined || typeof jwk !== "object" || jwk === null || Array.isArray(jwk)) {
    return undefined;
  }
  if (typeof jwk.pub !== "string") {
    return undefined;
  }
  const pub = withSmallOrderHalf(jwk.pub, random.pick(SMALL_ORDER_X));
  jwk.pub = pub;
  const headerClaims = parseObject(unb64(header));
  const nextHeader =
    headerClaims !== undefined && holder === claims && random.chance(0.8)
      ? b64(JSON.stringify({ ...headerClaims, kid: thumbprintOf(pub) }))
      : header;
  return seal(nextHeader, b64(JSON.stringify(claims)), signerOf(corpus, token), signature);
}

async function mutateEd25519(token: string, random: Random, corpus: Corpus): Promise<string> {
  const swapped = random.chance(0.3) ? withSmallOrderKey(token, random, corpus) : undefined;
  if (swapped === undefined) {
    return mutateSignature(token, random, corpus);
  }
  const [header = "", payload = "", signature = ""] = swapped.split(".");
  return random.chance(0.6) ? `${header}.${payload}.${withUniversalEd25519(signature)}` : swapped;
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
  const [header = "", payload = "", signature = ""] = leaf.split(".");
  return [segments[0], swapped, `${header}.${payload}.${withUniversalEd25519(signature)}`, ...segments.slice(3)].join(
    "~",
  );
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
  const jwk = input.jwk as { pub?: unknown } | undefined;
  const signer = corpus.signers.find((candidate) => candidate.pub === jwk?.pub);
  return signer === undefined
    ? input
    : { ...input, signature: b64(signWith(signer, "instance-request:v1", canonOf(input))) };
}

const CANON_TARGETS = [
  "/v1/instance/heartbeat",
  "/v1/instance/activate",
  "/v1/instance/activate/",
  "/v1/instance/revocations?x=1",
  "/v1/instance/trial/claim",
  "/v1/instance/trial/requests",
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
    const jwk = next.jwk as { pub?: unknown } | undefined;
    if (random.chance(0.5)) {
      const pub = withSmallOrderHalf(String(jwk?.pub ?? ""), random.pick(SMALL_ORDER_X));
      next.jwk = { kty: "AKP", alg: "mldsa65-ed25519", pub };
      next.jkt = thumbprintOf(pub);
      next.signature = withUniversalEd25519(String(next.signature));
      return;
    }
    const signature = new Uint8Array(unb64(String(next.signature)));
    if (signature.length !== COMPOSITE_BYTES.signature) {
      next.signature = "";
      return;
    }
    const ed25519 = signature.subarray(MLDSA_SIGNATURE_BYTES);
    next.signature = b64(
      concatBytes(signature.subarray(0, MLDSA_SIGNATURE_BYTES), withScalar(ed25519, scalarOf(ed25519) + GROUP_ORDER)),
    );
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

const COMPOSITE_FIELDS = ["signature", "message", "pub", "domain"] as const;
type CompositeField = (typeof COMPOSITE_FIELDS)[number];
const OTHER_DOMAINS = ["", "jws", "jws:v1\n", "jws:v2", "JWS:V1", " jws:v1", "unknown:v1", "jws:v1\u0000"];
const NOT_TEXT: unknown[] = [null, 1, true, [], {}, ["a"], { pub: "x" }];

function jwkOf(input: Input): Record<string, unknown> | undefined {
  const jwk = input.jwk;
  return typeof jwk === "object" && jwk !== null && !Array.isArray(jwk) ? (jwk as Record<string, unknown>) : undefined;
}

function compositeText(input: Input, field: CompositeField): string {
  const value = field === "pub" ? jwkOf(input)?.pub : input[field];
  return typeof value === "string" ? value : "";
}

function withCompositeText(input: Input, field: CompositeField, text: unknown): Input {
  if (field !== "pub") {
    return { ...input, [field]: text };
  }
  return { ...input, jwk: { ...(jwkOf(input) ?? {}), pub: text } };
}

function resignComposite(input: Input, corpus: Corpus): Input {
  const pub = compositeText(input, "pub");
  const domain = compositeText(input, "domain");
  const message = compositeText(input, "message");
  const signer = corpus.compositeSigners.find((candidate) => b64(candidate.publicKey) === pub);
  if (
    signer === undefined ||
    !SIGNATURE_DOMAINS.includes(domain as SignatureDomain) ||
    b64(unb64(message)) !== message
  ) {
    return input;
  }
  return { ...input, signature: b64(signComposite(signer, domain as SignatureDomain, unb64(message))) };
}

function resignedSometimes(input: Input, random: Random, corpus: Corpus): Input {
  return random.chance(0.5) ? resignComposite(input, corpus) : input;
}

async function compositeEd25519(input: Input, random: Random, corpus: Corpus): Promise<Input> {
  if (random.chance(0.4)) {
    const pub = withSmallOrderHalf(compositeText(input, "pub"), random.pick(SMALL_ORDER_X));
    const next = withCompositeText(input, "pub", pub);
    return random.chance(0.6) ? { ...next, signature: withUniversalEd25519(compositeText(next, "signature")) } : next;
  }
  const token = `${b64("{}")}.${b64("{}")}.${compositeText(input, "signature")}`;
  const mutated = await mutateSignature(token, random, corpus);
  return { ...input, signature: mutated.split(".")[2] ?? "" };
}

function compositeStructure(input: Input, random: Random): Input {
  const jwk = jwkOf(input) ?? {};
  const variants: (() => Input)[] = [
    () => ({ ...input, jwk: random.pick([null, 1, true, [], ["a"], "x", compositeText(input, "pub")]) }),
    () => ({
      ...input,
      jwk: { ...jwk, [random.pick(["priv", "d", "seed"])]: compositeText(input, "pub").slice(0, 43) },
    }),
    () => ({ ...input, jwk: { ...jwk, kty: random.pick(["OKP", "akp", "", null, "EC"]) } }),
    () => {
      const { alg: _alg, ...rest } = jwk;
      return {
        ...input,
        jwk: random.chance(0.5) ? rest : { ...rest, alg: random.pick(["ES384", "mldsa65-ed448", "", 1]) },
      };
    },
    () => {
      const { pub: _pub, ...rest } = jwk;
      return { ...input, jwk: rest };
    },
    () => {
      const { alg: _alg, ...rest } = input;
      return random.chance(0.5)
        ? rest
        : { ...rest, alg: random.pick(["ES384", "", null, COMPOSITE_ALGORITHM.toUpperCase(), 1]) };
    },
    () => ({ ...input, [random.pick(["message", "signature", "domain"])]: random.pick(NOT_TEXT) }),
    () => {
      const { [random.pick(["message", "signature", "domain", "jwk"])]: _gone, ...rest } = input;
      return rest;
    },
  ];
  return random.pick(variants)();
}

function compositeLimit(input: Input, random: Random): Input {
  const field = random.pick(["signature", "pub", "message"] as const);
  const bytes = new Uint8Array(unb64(compositeText(input, field)));
  const delta = random.pick([-2, -1, 1, 2, 64]);
  const resized = delta < 0 ? bytes.subarray(0, bytes.length + delta) : concatBytes(bytes, new Uint8Array(delta));
  return withCompositeText(input, field, b64(resized));
}

function compositeSplice(input: Input, random: Random, corpus: Corpus): Input {
  const other = random.pick(corpus.vectors.filter((vector) => vector.kind === "composite")).input as Input;
  const field = random.pick(["jwk", "signature", "message", "domain", "alg"]);
  return { ...input, [field]: structuredClone(other[field]) };
}

const COMPOSITE_MUTATORS: Partial<Record<Mutation, Mutator>> = {
  byte: (input, random, corpus) => {
    const field = random.pick(COMPOSITE_FIELDS);
    const next = withCompositeText(input, field, mutateText(compositeText(input, field), random));
    return field === "message" ? resignedSometimes(next, random, corpus) : next;
  },
  base64: (input, random) => {
    const field = random.pick(["signature", "message", "pub"] as const);
    const text = compositeText(input, field);
    return withCompositeText(
      input,
      field,
      random.chance(0.6) ? nonCanonicalLast(text, random) : `${text}${random.pick(["=", "==", "+", "/"])}`,
    );
  },
  ed25519: compositeEd25519,
  structure: compositeStructure,
  limit: compositeLimit,
  splice: (input, random, corpus) => resignedSometimes(compositeSplice(input, random, corpus), random, corpus),
  options: (input, random, corpus) =>
    resignedSometimes(
      { ...input, domain: random.chance(0.6) ? random.pick(SIGNATURE_DOMAINS) : random.pick(OTHER_DOMAINS) },
      random,
      corpus,
    ),
};

function each<Name extends string>(names: readonly Name[], make: (name: Name) => Mutator): Record<Name, Mutator> {
  return Object.fromEntries(names.map((name) => [name, make(name)])) as Record<Name, Mutator>;
}

const MUTATORS: Record<VectorKind, Partial<Record<Mutation, Mutator>>> = {
  bundle: { ...each(TOKEN_MUTATIONS, bundleMutator), options: bundleOptions, state: mutateBundleState },
  request: { ...each(TOKEN_MUTATIONS, tokenMutator), options: requestOptions },
  revocation: { ...each(TOKEN_MUTATIONS, tokenMutator), options: revocationOptions, state: mutateRevocationState },
  canon: each(Object.keys(CANON_EDITS) as (keyof typeof CANON_EDITS)[], canonMutator),
  composite: COMPOSITE_MUTATORS,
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
