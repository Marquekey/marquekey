import { createHash } from "node:crypto";
import { REVOCATION_TYP } from "../src/grammar.ts";
import { FORMAT_LIMITS } from "../src/limits.ts";
import {
  b64,
  type Corpus,
  claimsOf,
  type Input,
  type Signer,
  seal,
  signerOf,
  signJson,
  unb64,
} from "./differential.corpus.ts";
import type { Json } from "./differential.json.ts";
import type { Random } from "./differential.random.ts";

type Stored = Record<string, Json>;

const RECENT_REQS = 8;
const OTHER_PRODUCT = "prod_other";
const MODES = ["live", "test", "dev"];
const SEQ_VALUES: Json[] = [0, 1, 9, 10, 11, 2 ** 53 - 1, 2 ** 53, -1, 1.5, "10", null];
const COUNTER_VALUES: Json[] = [0, 1, 2 ** 53 - 1, 2 ** 53, -1, 1.5, "1", null, [], {}];
const WRONG_TYPES: Json[] = [null, [], {}, "x", 1, -1, 1.5, true, [null], { a: null }];

function objectOf(value: unknown): Stored {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? structuredClone(value as Stored) : {};
}

function configuredRoots(input: Input, corpus: Corpus): Signer[] {
  const configured = [
    ...(Array.isArray(input.roots) ? input.roots : []),
    ...(typeof input.devRoot === "string" ? [input.devRoot] : []),
  ];
  const found = corpus.rootSigners.filter((signer) => configured.includes(signer.root));
  return found.length > 0 ? found : corpus.rootSigners;
}

function modeOf(signer: Signer): string {
  return signer.root?.split("_")[2] ?? "live";
}

function storedList(input: Input, random: Random, corpus: Corpus, kid: string): string {
  const base = claimsOf(random.pick(corpus.revocations));
  const signer = random.pick(corpus.rootSigners);
  const product = typeof input.product === "string" ? input.product : OTHER_PRODUCT;
  const iss = random.chance(0.8) ? kid : signer.kid;
  const variants: (() => Stored)[] = [
    () => ({ ...base, iss, aud: product, mod: modeOf(signer) }),
    () => ({ ...base, iss, aud: random.pick([OTHER_PRODUCT, ...corpus.products]), mod: modeOf(signer) }),
    () => ({ ...base, iss, aud: product, mod: random.pick(MODES) }),
    () => ({ ...base, iss, aud: product, mod: modeOf(signer), seq: random.pick(SEQ_VALUES) }),
    () => ({ ...base, iss, aud: product, mod: modeOf(signer), revoked: random.pick(WRONG_TYPES) }),
  ];
  const header = { alg: "mldsa65-ed25519", typ: REVOCATION_TYP, kid: random.chance(0.9) ? iss : signer.kid };
  return signJson(header, random.pick(variants)(), signer);
}

function tamper(token: string, random: Random, corpus: Corpus): string {
  const [header = "", payload = "", signature = ""] = token.split(".");
  const variants: (() => string)[] = [
    () => `${header}.${payload}.${signature.slice(0, -2)}${signature.endsWith("AA") ? "QA" : "AA"}`,
    () => token.slice(0, random.int(token.length)),
    () => `${token}${random.pick(["~", " ", "."])}`,
    () => {
      const claims = claimsOf(token);
      const changed = { ...claims, seq: random.pick(SEQ_VALUES) };
      return seal(
        header,
        b64(JSON.stringify(changed)),
        random.chance(0.5) ? signerOf(corpus, token) : undefined,
        signature,
      );
    },
    () => seal(header, b64(Buffer.concat([unb64(payload), Buffer.from(" ")])), signerOf(corpus, token), signature),
    () => random.pick(corpus.segments),
  ];
  return random.pick(variants)();
}

function withRevocation(input: Input, state: Stored, random: Random, corpus: Corpus): Stored {
  const revocations = objectOf(state.revocations);
  const roots = configuredRoots(input, corpus);
  const kid = random.chance(0.85) ? random.pick(roots).kid : random.pick(corpus.signers).kid;
  const existing = Object.entries(revocations);
  const variants: (() => Json)[] = [
    () => ({ seq: random.pick(SEQ_VALUES), token: storedList(input, random, corpus, kid) }),
    () => {
      const [, entry] = existing.length > 0 ? random.pick(existing) : ["", { token: random.pick(corpus.revocations) }];
      const stored = objectOf(entry);
      return { ...stored, token: tamper(String(stored.token ?? ""), random, corpus) };
    },
    () => ({ seq: random.pick(SEQ_VALUES), token: random.pick(corpus.revocations) }),
    () => ({ token: random.pick(corpus.revocations) }),
    () => ({ seq: 1 }),
    () => random.pick(WRONG_TYPES),
  ];
  return { ...state, revocations: { ...revocations, [kid]: random.pick(variants)() } };
}

function fingerprint(seed: string): string {
  return b64(createHash("sha256").update(seed).digest());
}

function recentReqsOf(state: Stored, random: Random): Json {
  const current = Array.isArray(state.recentReqs) ? state.recentReqs : [];
  const fresh = (count: number) => Array.from({ length: count }, (_, index) => fingerprint(`recent/${index}`));
  const variants: (() => Json)[] = [
    () => fresh(random.pick([RECENT_REQS - 1, RECENT_REQS, RECENT_REQS + 1, FORMAT_LIMITS.features + 1])),
    () => [...current, ...current],
    () => [...current, random.pick(["x", "", fingerprint("a").slice(1), `${fingerprint("a")}=`, 1, null])],
    () => random.pick(WRONG_TYPES),
  ];
  return random.pick(variants)();
}

function channelPubOf(state: Stored, random: Random): Json {
  const current = objectOf(state.maxPubByChannelName);
  const key = random.pick([
    ...Object.keys(current),
    "stable/cli",
    "beta/cli",
    "stable/",
    "/cli",
    "stable",
    "STABLE/cli",
  ]);
  const value = typeof current[key] === "number" ? (current[key] as number) : 0;
  return { ...current, [key]: random.pick([value - 1, value, value + 1, ...COUNTER_VALUES]) };
}

function counterState(state: Stored, random: Random, input: Input): Stored {
  const leaf = claimsOf(typeof input.bundle === "string" ? (input.bundle.split("~")[2] ?? "") : "");
  const iat = typeof leaf.iat === "number" ? leaf.iat : 0;
  const sub = typeof leaf.sub === "string" ? leaf.sub : "lic_x";
  const near = random.pick([iat - 1, iat, iat + 1, ...COUNTER_VALUES]);
  const ahead = random.pick([iat + 86_700, iat + 86_701, iat + 3_600, ...COUNTER_VALUES]);
  return random.pick<Stored>([
    { ...state, maxIat: near },
    { ...state, maxSeenNow: ahead },
    { ...state, maxIatBySub: { ...objectOf(state.maxIatBySub), [sub]: near } },
  ]);
}

export function mutateBundleState(input: Input, random: Random, corpus: Corpus): Input {
  const state = objectOf(input.state);
  const variants: (() => unknown)[] = [
    () => withRevocation(input, state, random, corpus),
    () => withRevocation(input, withRevocation(input, state, random, corpus), random, corpus),
    () => ({ ...state, recentReqs: recentReqsOf(state, random) }),
    () => ({ ...state, maxPubByChannelName: channelPubOf(state, random) }),
    () => counterState(state, random, input),
    () => ({
      ...state,
      [random.pick(["maxIat", "maxSeenNow", "revocations", "maxIatBySub", "maxPubByChannelName", "recentReqs"])]:
        random.pick(WRONG_TYPES),
    }),
    () => random.pick(WRONG_TYPES),
  ];
  return { ...input, state: random.pick(variants)() };
}

export function mutateRevocationState(input: Input, random: Random, corpus: Corpus): Input {
  const state = objectOf(input.state);
  const variants: (() => unknown)[] = [
    () => withRevocation(input, state, random, corpus),
    () => ({ revocations: random.pick(WRONG_TYPES) }),
    () => random.pick(WRONG_TYPES),
  ];
  return { ...input, state: random.pick(variants)() };
}
