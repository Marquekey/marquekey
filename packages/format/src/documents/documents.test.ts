import { describe, expect, test } from "bun:test";
import type { z } from "zod";
import { decodeBase64url } from "../encoding.ts";
import {
  ACTIVATION_REQUEST_TYP,
  ARTIFACT_MANIFEST_TYP,
  BRAND_TYP,
  BUNDLE_LEAF_TYPS,
  BUNDLE_PREFIX,
  BUNDLE_SEPARATOR,
  DEACTIVATION_REQUEST_TYP,
  EMISSION_REPORT_TYP,
  INSTANCE_HEADERS,
  ISSUER_REQUEST_TYP,
  ISSUER_TYP,
  LICENSE_TYP,
  REFRESH_REQUEST_TYP,
  REVOCATION_TYP,
  TRIAL_CLAIM_TYP,
  TRIAL_REQUEST_TYP,
} from "../grammar.ts";
import { parseCompactJws } from "../jws.ts";
import { FORMAT_LIMITS } from "../limits.ts";
import { isSourceUrl } from "../src-url.ts";
import { FormatError, type VerifierError } from "../verifier-errors.ts";
import { artifactManifestClaimsSchema } from "./artifact-manifest.ts";
import { brandClaimsSchema } from "./brand.ts";
import { emissionReportClaimsSchema } from "./emission-report.ts";
import { DOCUMENT_TYPS, type DocumentTyp, jwsHeaderSchema } from "./envelope.ts";
import { issuerClaimsSchema } from "./issuer.ts";
import { issuerRequestSchema } from "./issuer-request.ts";
import { licenseClaimsSchema } from "./license.ts";
import {
  activationRequestSchema,
  deactivationRequestSchema,
  refreshRequestSchema,
  trialClaimSchema,
  trialRequestSchema,
} from "./requests.ts";
import { revocationClaimsSchema } from "./revocation.ts";
import { instanceRequestCanonSchema, instanceSignatureSchema } from "./signature.ts";

const SIZE_ORIGINS = new Set(["string", "array", "object", "depth", "bytes"]);

function isSizeIssue(issue: z.core.$ZodIssue): boolean {
  if (issue.code === "too_big") {
    return SIZE_ORIGINS.has(issue.origin);
  }
  if (issue.code === "invalid_key" || issue.code === "invalid_element") {
    return issue.issues.some(isSizeIssue);
  }
  return false;
}

function claimsErrorCode(error: z.ZodError): "too_large" | "malformed" {
  return error.issues.some(isSizeIssue) ? "too_large" : "malformed";
}

function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

const JKT = "NzbLsXh8uDCcd-6MNwXF4W_7noWXFZAfHkxZsRGC9Xs";
const ROOT_KID = base64url(new Uint8Array(32).fill(7));
const PUBLIC_KEY = base64url(new Uint8Array(1984).fill(9));
const NONCE = base64url(new Uint8Array(16).fill(3));
const SIGNATURE = base64url(new Uint8Array(3373).fill(1));
const SHA256 = "ab".repeat(32);
const JWK = { kty: "AKP", alg: "mldsa65-ed25519", pub: PUBLIC_KEY };

function encodeJson(json: unknown): string {
  return base64url(new TextEncoder().encode(typeof json === "string" ? json : JSON.stringify(json)));
}

function compactJws(
  typ: string,
  payload: unknown,
  header: unknown = { alg: "mldsa65-ed25519", typ, kid: "iss_01JB7Q2M4X" },
) {
  return `${encodeJson(header)}.${encodeJson(payload)}.${SIGNATURE}`;
}

function errorCode(run: () => unknown): VerifierError | "ok" {
  try {
    run();
    return "ok";
  } catch (error) {
    if (error instanceof FormatError) {
      return error.code;
    }
    throw error;
  }
}

function claimsCode(schema: z.ZodType, payload: unknown, typ: DocumentTyp): VerifierError | "ok" {
  return errorCode(() => {
    const parsed = schema.safeParse(parseCompactJws(compactJws(typ, payload), typ).payload);
    if (!parsed.success) {
      throw new FormatError(claimsErrorCode(parsed.error));
    }
  });
}

const LICENSE_EXAMPLE = {
  iss: "iss_01JB7Q2M4X",
  aud: "prod_01JB7P9K2A",
  sub: "lic_01JB7R1N8C",
  jti: "doc_01JB7S3T5V",
  mod: "live",
  cnf: { jkt: "NzbLsXh8uDCcd-6MNwXF4W_7noWXFZAfHkxZsRGC9Xs" },
  iat: 1792310400,
  nbf: 1792310400,
  exp: 1794902400,
  grace: 1209600,
  cte: 1823846400,
  plan: "plan_01JB7P9Z3D",
  cus: "cus_01JB7R0F1Q",
  features: ["sso", "audit"],
  limits: { seats: 25, "sso.users": 20 },
  term: { kind: "subscription", interval: "P1M" },
  src: "https://licenses.acme.com",
  meta: { regions: ["us", "eu"] },
  msv: 2,
};

const ISSUER_EXAMPLE = {
  iss: ROOT_KID,
  sub: "iss_01JB7Q2M4X8Z3D5F6G7H8J9K0M",
  aud: "prod_01JB7P9K2A",
  mod: "live",
  cnf: { jwk: JWK },
  iat: 1792000000,
  nbf: 1792000000,
  exp: 1823536000,
  grace: 5184000,
  cap: ["license.issue"],
  features: ["*"],
  limits: { seats: 2000, servers: 200 },
  mdl: 7776000,
  mac: 1000000000,
  name: "Acme Hosting",
};

const ISSUER_REQUEST_EXAMPLE = {
  jwk: JWK,
  aud: "prod_01JB7P9K2A",
  mod: "live",
  sub: "iss_01JB7Q2M4X8Z3D5F6G7H8J9K0M",
  iat: 1792000000,
  nonce: NONCE,
  name: "Acme Hosting",
  want: { cap: ["license.issue"], features: ["*"], limits: {}, mdl: 7776000, mac: 1000000000 },
};

const REVOCATION_EXAMPLE = {
  iss: ROOT_KID,
  aud: "prod_01JB7P9K2A",
  mod: "live",
  iat: 1795000000,
  seq: 4,
  revoked: [{ kid: "iss_01JA0RV0K3D5F6G7H8J9K0MNPQ", at: 1794990000 }],
};

const MANIFEST_EXAMPLE = {
  iss: "iss_01JB7Q2M4X",
  aud: "prod_01JB7P9K2A",
  mod: "live",
  sub: "art_01JC0Q2M4X8Z3D5F6G7H8J9K0M",
  name: "cli",
  iat: 1795000000,
  exp: 1826536000,
  version: "2.4.0",
  channel: "stable",
  pub: 1794990000,
  files: [{ path: "acme-linux-amd64.tar.gz", size: 18311221, sha256: SHA256 }],
};

const BRAND_EXAMPLE = {
  iss: "iss_01JB7Q2M4X",
  aud: "prod_01JB7P9K2A",
  mod: "live",
  sub: "brd_01JB7Q2M4X",
  ver: 3,
  iat: 1795000000,
  nbf: 1795000000,
  exp: 1826536000,
  brand: { name: "Acme", colors: { primary: "#112233" } },
  assets: [{ kind: "logo", path: "logo.svg", sha256: SHA256 }],
};

const EMISSION_REPORT_EXAMPLE = {
  iss: "iss_01JB7Q2M4X",
  aud: "prod_01JB7P9K2A",
  mod: "live",
  sub: "rsl_01JB7Q2M4X",
  iat: 1795000000,
  period: "2026-10",
  data: { licenses: { active: 4 }, byPlan: [{ plan: "plan_1", active: 4 }] },
};

const ACTIVATION_REQUEST = {
  jwk: JWK,
  aud: "prod_01JB7P9K2A",
  mod: "live",
  lkh: JKT,
  epoch: 0,
  nonce: NONCE,
  iat: 1795000000,
  takeover: false,
  hostname: "build-01.internal",
  version: "1.4.2",
  labels: { profile: "edge" },
  usage: { seats: 4 },
};

const REFRESH_REQUEST = {
  jwk: JWK,
  aud: "prod_01JB7P9K2A",
  sub: "lic_01JB7R1N8C",
  epoch: 2,
  nonce: NONCE,
  iat: 1795000000,
  takeover: true,
  version: "1.4.2",
  labels: { profile: "edge" },
  usage: { seats: 4 },
};

const DEACTIVATION_REQUEST = {
  jwk: JWK,
  aud: "prod_01JB7P9K2A",
  sub: "lic_01JB7R1N8C",
  epoch: 2,
  nonce: NONCE,
  iat: 1795000000,
};

const TRIAL_REQUEST = {
  jwk: JWK,
  aud: "prod_01JB7P9K2A",
  epoch: 0,
  nonce: NONCE,
  iat: 1795000000,
  returnUrl: "http://localhost:8080/license",
  email: "ops@example.com",
  version: "1.4.2",
};

const TRIAL_CLAIM = { jwk: JWK, aud: "prod_01JB7P9K2A", nonce: NONCE, iat: 1795000000 };

const DOCUMENTS: [string, z.ZodType, DocumentTyp, Record<string, unknown>][] = [
  ["license", licenseClaimsSchema, LICENSE_TYP, LICENSE_EXAMPLE],
  ["issuer certificate", issuerClaimsSchema, ISSUER_TYP, ISSUER_EXAMPLE],
  ["issuer request", issuerRequestSchema, ISSUER_REQUEST_TYP, ISSUER_REQUEST_EXAMPLE],
  ["revocation list", revocationClaimsSchema, REVOCATION_TYP, REVOCATION_EXAMPLE],
  ["artifact manifest", artifactManifestClaimsSchema, ARTIFACT_MANIFEST_TYP, MANIFEST_EXAMPLE],
  ["brand", brandClaimsSchema, BRAND_TYP, BRAND_EXAMPLE],
  ["emission report", emissionReportClaimsSchema, EMISSION_REPORT_TYP, EMISSION_REPORT_EXAMPLE],
  ["activation request", activationRequestSchema, ACTIVATION_REQUEST_TYP, ACTIVATION_REQUEST],
  ["refresh request", refreshRequestSchema, REFRESH_REQUEST_TYP, REFRESH_REQUEST],
  ["deactivation request", deactivationRequestSchema, DEACTIVATION_REQUEST_TYP, DEACTIVATION_REQUEST],
  ["trial request", trialRequestSchema, TRIAL_REQUEST_TYP, TRIAL_REQUEST],
  ["trial claim", trialClaimSchema, TRIAL_CLAIM_TYP, TRIAL_CLAIM],
];

describe("every typ (F 4.1 to 4.13)", () => {
  test("there is one schema per typ of F 4.1", () => {
    expect(DOCUMENTS.map(([, , typ]) => typ).sort()).toEqual([...DOCUMENT_TYPS].sort());
  });

  for (const [name, schema, typ, example] of DOCUMENTS) {
    test(`the ${name} example of spec F validates through the envelope`, () => {
      expect(claimsCode(schema, example, typ)).toBe("ok");
    });

    test(`a ${name} with unknown claims passes and drops them`, () => {
      const parsed = schema.parse({ ...example, x_future: { nested: [1, 2] }, other: "value" });
      expect(parsed).not.toHaveProperty("x_future");
      expect(claimsCode(schema, { ...example, x_future: 1 }, typ)).toBe("ok");
    });

    test(`a ${name} with a known claim of the wrong type is malformed`, () => {
      for (const key of Object.keys(example)) {
        const value = example[key];
        const wrong = typeof value === "string" ? 12 : "wrong";
        expect({ key, code: claimsCode(schema, { ...example, [key]: wrong }, typ) }).toEqual({
          key,
          code: "malformed",
        });
      }
    });

    test(`a ${name} with \`aud\` as an array is malformed`, () => {
      expect(claimsCode(schema, { ...example, aud: [example.aud] }, typ)).toBe("malformed");
    });
  }
});

describe("JWS envelope (F 4.1)", () => {
  const header = { alg: "mldsa65-ed25519", typ: LICENSE_TYP, kid: "iss_01JB7Q2M4X" } as const;
  const parse = (token: string) => errorCode(() => parseCompactJws(token, LICENSE_TYP));

  test("the header has exactly alg, typ and kid in any order", () => {
    const parsed = parseCompactJws(
      compactJws(LICENSE_TYP, LICENSE_EXAMPLE, { kid: "iss_01JB7Q2M4X", typ: LICENSE_TYP, alg: "mldsa65-ed25519" }),
      LICENSE_TYP,
    );
    expect(parsed.header).toEqual(header);
    expect(parsed.signature).toHaveLength(3373);
    expect(parsed.signingInput.split(".")).toHaveLength(2);
    for (const member of ["jwk", "x5c", "b64", "jku", "x5u", "cty"]) {
      expect({ member, code: parse(compactJws(LICENSE_TYP, {}, { ...header, [member]: "x" })) }).toEqual({
        member,
        code: "malformed",
      });
    }
    expect(parse(compactJws(LICENSE_TYP, {}, { alg: "mldsa65-ed25519", typ: LICENSE_TYP }))).toBe("malformed");
  });

  test("crit is rejected with crit_present, by the parser and by the header schema", () => {
    expect(parse(compactJws(LICENSE_TYP, {}, { ...header, crit: ["exp"] }))).toBe("crit_present");
    expect(jwsHeaderSchema.safeParse({ ...header, crit: ["exp"] }).success).toBe(false);
    expect(jwsHeaderSchema.safeParse(header).success).toBe(true);
  });

  test("any alg other than mldsa65-ed25519 is unsupported_alg", () => {
    for (const alg of ["none", "HS256", "ES256", "EdDSA", "eddsa", "ML-DSA-65-Ed25519", "MLDSA65-ED25519"]) {
      expect(parse(compactJws(LICENSE_TYP, {}, { ...header, alg }))).toBe("unsupported_alg");
    }
  });

  test("typ is compared byte for byte, without a media type prefix", () => {
    for (const typ of ["application/license+jwt", "License+JWT", ISSUER_TYP]) {
      expect(parse(compactJws(LICENSE_TYP, {}, { ...header, typ }))).toBe("typ_mismatch");
    }
  });

  test("duplicated keys in the header or the payload are malformed", () => {
    expect(
      parse(`${encodeJson('{"alg":"mldsa65-ed25519","typ":"license+jwt","kid":"a","kid":"b"}')}.e30.${SIGNATURE}`),
    ).toBe("malformed");
    const duplicated = `{"iss":"a","iss":"b"}`;
    expect(parse(`${encodeJson(header)}.${encodeJson(duplicated)}.${SIGNATURE}`)).toBe("malformed");
    const escaped = `{"sub":"a","\\u0073ub":"b"}`;
    expect(parse(`${encodeJson(header)}.${encodeJson(escaped)}.${SIGNATURE}`)).toBe("malformed");
  });

  test("padding, foreign characters and non canonical trailing bits are malformed", () => {
    const token = compactJws(LICENSE_TYP, LICENSE_EXAMPLE);
    const [h = "", p = "", s = ""] = token.split(".");
    expect(parse(token)).toBe("ok");
    expect(parse(`${h}.${p}.${s}==`)).toBe("malformed");
    expect(parse(`${h}.${p}+.${s}`)).toBe("malformed");
    expect(parse(`${h}.${p}.${s.slice(0, -1)}B`)).toBe("malformed");
    expect(errorCode(() => decodeBase64url("AQ"))).toBe("ok");
    expect(errorCode(() => decodeBase64url("AR"))).toBe("malformed");
    expect(errorCode(() => decodeBase64url("A"))).toBe("malformed");
  });

  test("a compact JWS has three parts and an object payload", () => {
    expect(parse(`${encodeJson(header)}.${encodeJson({})}`)).toBe("malformed");
    expect(parse(`${encodeJson(header)}.${encodeJson({})}.${SIGNATURE}.x`)).toBe("malformed");
    expect(parse(`${encodeJson(header)}.${encodeJson([1])}.${SIGNATURE}`)).toBe("malformed");
    expect(parse(`${encodeJson(header)}..${SIGNATURE}`)).toBe("malformed");
  });

  test("a JWS over 64 KiB is too_large", () => {
    const filler = "a".repeat(FORMAT_LIMITS.jwsBytes);
    expect(parse(compactJws(LICENSE_TYP, { ...LICENSE_EXAMPLE, filler }))).toBe("too_large");
  });
});

describe("license claims (F 4.3)", () => {
  const code = (payload: unknown) => claimsCode(licenseClaimsSchema, payload, LICENSE_TYP);
  const raw = (json: string) =>
    errorCode(() => {
      const token = `${encodeJson({ alg: "mldsa65-ed25519", typ: LICENSE_TYP, kid: "iss_01JB7Q2M4X" })}.${encodeJson(json)}.${SIGNATURE}`;
      const parsed = licenseClaimsSchema.safeParse(parseCompactJws(token, LICENSE_TYP).payload);
      if (!parsed.success) {
        throw new FormatError(claimsErrorCode(parsed.error));
      }
    });
  const withClaim = (claim: string) => `${JSON.stringify(LICENSE_EXAMPLE).slice(0, -1)},${claim}}`;

  test("every required claim is required", () => {
    for (const key of ["iss", "aud", "sub", "jti", "mod", "cnf", "iat", "nbf", "exp", "grace", "plan", "cus"]) {
      const { [key]: _, ...rest } = LICENSE_EXAMPLE as Record<string, unknown>;
      expect({ key, code: code(rest) }).toEqual({ key, code: "malformed" });
    }
    for (const key of ["features", "limits", "src"]) {
      const { [key]: _, ...rest } = LICENSE_EXAMPLE as Record<string, unknown>;
      expect({ key, code: code(rest) }).toEqual({ key, code: "malformed" });
    }
    const { cte: _cte, term: _term, meta: _meta, msv: _msv, ...minimal } = LICENSE_EXAMPLE;
    expect(code({ ...minimal, limits: {} })).toBe("ok");
  });

  test("integers follow the grammar of F 4.14", () => {
    expect(raw(withClaim('"x":1'))).toBe("ok");
    for (const value of ["1.0", "1e3", "-0", "9007199254740992", "9007199254740993", "-1"]) {
      const json = JSON.stringify(LICENSE_EXAMPLE).replace('"grace":1209600', `"grace":${value}`);
      expect({ value, code: raw(json) }).toEqual({ value, code: "malformed" });
    }
    expect(code({ ...LICENSE_EXAMPLE, limits: { seats: Number.MAX_SAFE_INTEGER } })).toBe("ok");
  });

  test("mod is test, live or dev, and cnf carries a thumbprint", () => {
    for (const mod of ["test", "live", "dev"]) {
      expect(code({ ...LICENSE_EXAMPLE, mod })).toBe("ok");
    }
    expect(code({ ...LICENSE_EXAMPLE, mod: "e_staging" })).toBe("malformed");
    expect(code({ ...LICENSE_EXAMPLE, cnf: {} })).toBe("malformed");
    expect(code({ ...LICENSE_EXAMPLE, cnf: { jkt: `${JKT.slice(0, -1)}t` } })).toBe("malformed");
  });

  test("features are unique, never *, and at most 256", () => {
    expect(code({ ...LICENSE_EXAMPLE, features: ["sso", "sso"] })).toBe("malformed");
    expect(code({ ...LICENSE_EXAMPLE, features: ["*"] })).toBe("malformed");
    expect(code({ ...LICENSE_EXAMPLE, features: ["Sso"] })).toBe("malformed");
    expect(code({ ...LICENSE_EXAMPLE, features: ["reports.extended", "access.keyRotation", "a.b.c.d"] })).toBe("ok");
    expect(code({ ...LICENSE_EXAMPLE, features: ["a.b.c.d.e"] })).toBe("malformed");
    const many = (count: number) => Array.from({ length: count }, (_, index) => `f${index}`);
    expect(code({ ...LICENSE_EXAMPLE, features: many(256) })).toBe("ok");
    expect(code({ ...LICENSE_EXAMPLE, features: many(257) })).toBe("too_large");
    expect(code({ ...LICENSE_EXAMPLE, features: [`f${"a".repeat(127)}`] })).toBe("ok");
    expect(code({ ...LICENSE_EXAMPLE, features: [`f${"a".repeat(128)}`] })).toBe("too_large");
  });

  test("limits have at most 64 keys with the key grammar", () => {
    const limits = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`l${index}`, 1]));
    expect(code({ ...LICENSE_EXAMPLE, limits: limits(64) })).toBe("ok");
    expect(code({ ...LICENSE_EXAMPLE, limits: limits(65) })).toBe("too_large");
    expect(code({ ...LICENSE_EXAMPLE, limits: { [`l${"a".repeat(128)}`]: 1 } })).toBe("too_large");
    expect(code({ ...LICENSE_EXAMPLE, limits: { Seats: 1 } })).toBe("malformed");
    expect(code({ ...LICENSE_EXAMPLE, limits: { seats: -1 } })).toBe("malformed");
  });

  test("an unknown term kind or an invalid interval is treated as fixed", () => {
    const termOf = (term: unknown) => licenseClaimsSchema.parse({ ...LICENSE_EXAMPLE, term }).term;
    expect(termOf({ kind: "subscription", interval: "P1Y" })).toEqual({ kind: "subscription", interval: "P1Y" });
    expect(termOf({ kind: "perpetual" })).toEqual({ kind: "perpetual" });
    expect(termOf({ kind: "trial" })).toEqual({ kind: "trial" });
    expect(termOf({ kind: "rental" })).toEqual({ kind: "fixed" });
    expect(termOf({ kind: "subscription", interval: "P0M" })).toEqual({ kind: "fixed" });
    expect(termOf({ kind: "subscription", interval: "P1W" })).toEqual({ kind: "fixed" });
    expect(termOf({ kind: "subscription" })).toEqual({ kind: "fixed" });
    expect(termOf(undefined)).toEqual({ kind: "fixed" });
    expect(code({ ...LICENSE_EXAMPLE, term: "subscription" })).toBe("malformed");
  });

  test("meta has depth 2: scalars or lists of scalars inside an object inside meta", () => {
    expect(code({ ...LICENSE_EXAMPLE, meta: { a: 1, b: [1, "x", null, 0.5], c: { d: [true], e: "x" } } })).toBe("ok");
    expect(raw(withClaim('"meta":{"ratio":0.5,"big":1e400}').replace(/,"meta":\{"regions":\["us","eu"\]\}/, ""))).toBe(
      "ok",
    );
    expect(code({ ...LICENSE_EXAMPLE, meta: { c: { d: { e: 1 } } } })).toBe("too_large");
    expect(code({ ...LICENSE_EXAMPLE, meta: { c: { d: [[1]] } } })).toBe("too_large");
    expect(code({ ...LICENSE_EXAMPLE, meta: { list: [{ a: 1 }] } })).toBe("too_large");
    expect(code({ ...LICENSE_EXAMPLE, meta: ["us"] })).toBe("malformed");
  });

  test("meta has at most 4096 bytes measured on its raw text", () => {
    const meta = (bytes: number) => ({ a: "x".repeat(bytes - '{"a":""}'.length) });
    expect(code({ ...LICENSE_EXAMPLE, meta: meta(4096) })).toBe("ok");
    expect(code({ ...LICENSE_EXAMPLE, meta: meta(4097) })).toBe("too_large");
    const withoutMeta = (json: string) => json.replace(/,"meta":\{"regions":\["us","eu"\]\}/, "");
    const spaced = (padding: string) => `{${padding}"a" : "${"x".repeat(4096 - '{ "a" : "" }'.length)}" }`;
    expect(raw(withoutMeta(withClaim(`"meta":${spaced(" ")}`)))).toBe("ok");
    expect(raw(withoutMeta(withClaim(`"meta":${spaced("  ")}`)))).toBe("too_large");
  });

  test("cus_name has at most 200 UTF-8 bytes", () => {
    expect(code({ ...LICENSE_EXAMPLE, cus_name: "é".repeat(100) })).toBe("ok");
    expect(code({ ...LICENSE_EXAMPLE, cus_name: `${"é".repeat(100)}a` })).toBe("too_large");
  });

  test("src is a string here; its grammar (5.3) is invalid_src in the verifier", () => {
    expect(code({ ...LICENSE_EXAMPLE, src: "http://evil.example" })).toBe("ok");
    expect(code({ ...LICENSE_EXAMPLE, src: 1 })).toBe("malformed");
  });
});

describe("issuer certificate and request (F 4.4, 4.4.1)", () => {
  const code = (payload: unknown) => claimsCode(issuerClaimsSchema, payload, ISSUER_TYP);

  test("* is allowed only as the single feature of a certificate", () => {
    expect(code({ ...ISSUER_EXAMPLE, features: ["sso", "audit"] })).toBe("ok");
    expect(code({ ...ISSUER_EXAMPLE, features: ["*", "sso"] })).toBe("malformed");
    expect(code({ ...ISSUER_EXAMPLE, features: ["*", "*"] })).toBe("malformed");
  });

  test("a certificate cap is an open list: unknown capabilities are accepted, unique and at most 16", () => {
    const allCaps = ["license.issue", "brand.sign", "report.sign", "artifact.sign"];
    expect(code({ ...ISSUER_EXAMPLE, cap: allCaps })).toBe("ok");
    expect(code({ ...ISSUER_EXAMPLE, cap: ["license.issue", "future.sign"] })).toBe("ok");
    expect(code({ ...ISSUER_EXAMPLE, cap: ["license.issue", "license.issue"] })).toBe("malformed");
    expect(code({ ...ISSUER_EXAMPLE, cap: ["License Issue"] })).toBe("malformed");
    const caps = (count: number) => Array.from({ length: count }, (_, index) => `cap${index}.sign`);
    expect(code({ ...ISSUER_EXAMPLE, cap: caps(16) })).toBe("ok");
    expect(code({ ...ISSUER_EXAMPLE, cap: caps(17) })).toBe("too_large");
  });

  test("an issuer request only asks for capabilities of the catalog", () => {
    const want = { ...ISSUER_REQUEST_EXAMPLE.want, cap: ["license.issue", "future.sign"] };
    expect(claimsCode(issuerRequestSchema, { ...ISSUER_REQUEST_EXAMPLE, want }, ISSUER_REQUEST_TYP)).toBe("malformed");
  });

  test("the public key is a composite AKP JWK without priv, d or seed", () => {
    expect(code({ ...ISSUER_EXAMPLE, cnf: { jwk: { ...JWK, kid: "extra", use: "sig" } } })).toBe("ok");
    expect(code({ ...ISSUER_EXAMPLE, cnf: { jwk: { ...JWK, priv: PUBLIC_KEY } } })).toBe("malformed");
    expect(code({ ...ISSUER_EXAMPLE, cnf: { jwk: { ...JWK, d: PUBLIC_KEY } } })).toBe("malformed");
    expect(code({ ...ISSUER_EXAMPLE, cnf: { jwk: { ...JWK, seed: PUBLIC_KEY } } })).toBe("malformed");
    expect(code({ ...ISSUER_EXAMPLE, cnf: { jwk: { ...JWK, alg: "EdDSA" } } })).toBe("malformed");
    expect(code({ ...ISSUER_EXAMPLE, cnf: { jwk: { kty: "OKP", crv: "Ed25519", x: JKT } } })).toBe("malformed");
    expect(code({ ...ISSUER_EXAMPLE, iss: "not a thumbprint" })).toBe("malformed");
  });

  test("sub is an issuer id (prefix and ULID), so every certificate can be revoked", () => {
    expect(code({ ...ISSUER_EXAMPLE, sub: "iss_01JB7Q2M4X" })).toBe("malformed");
    expect(code({ ...ISSUER_EXAMPLE, sub: "prod_01JB7P9K2A" })).toBe("malformed");
  });

  test("the request asks for ceilings in want and may suggest a sub", () => {
    const { sub: _sub, name: _name, ...minimal } = ISSUER_REQUEST_EXAMPLE;
    expect(claimsCode(issuerRequestSchema, minimal, ISSUER_REQUEST_TYP)).toBe("ok");
    const { want: _want, ...withoutWant } = ISSUER_REQUEST_EXAMPLE;
    expect(claimsCode(issuerRequestSchema, withoutWant, ISSUER_REQUEST_TYP)).toBe("malformed");
    expect(claimsCode(issuerRequestSchema, { ...ISSUER_REQUEST_EXAMPLE, nonce: "short" }, ISSUER_REQUEST_TYP)).toBe(
      "malformed",
    );
  });
});

describe("revocation list (F 4.7)", () => {
  const code = (payload: unknown) => claimsCode(revocationClaimsSchema, payload, REVOCATION_TYP);
  const entries = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      kid: `iss_01JB7Q2M4X8Z3D5F6G7H${String(index).padStart(6, "0")}`,
      at: 1794990000,
    }));

  test("up to 500 entries with real ids fit in 64 KiB; 501 is too_large", () => {
    expect(code({ ...REVOCATION_EXAMPLE, revoked: entries(500) })).toBe("ok");
    expect(code({ ...REVOCATION_EXAMPLE, revoked: entries(501) })).toBe("too_large");
  });

  test("an entry kid is an issuer id (prefix and ULID) of at most 40 bytes", () => {
    expect(code({ ...REVOCATION_EXAMPLE, revoked: [{ kid: "iss_01JA0RV0K3D5F6G7H8J9K0MNPQ", at: 1 }] })).toBe("ok");
    expect(code({ ...REVOCATION_EXAMPLE, revoked: [{ kid: "i".repeat(41), at: 1 }] })).toBe("too_large");
    for (const kid of ["x:y.z", "i".repeat(40), "iss_01ja0rv0k3d5f6g7h8j9k0mnpq", "iss_81JA0RV0K3D5F6G7H8J9K0MNPQ"]) {
      expect(code({ ...REVOCATION_EXAMPLE, revoked: [{ kid, at: 1 }] })).toBe("malformed");
    }
  });
});

describe("instance requests (F 4.9)", () => {
  const code = (payload: unknown) => claimsCode(activationRequestSchema, payload, ACTIVATION_REQUEST_TYP);

  test("an activation request carries exactly one of lkh and alc", () => {
    const { lkh, ...withoutKey } = ACTIVATION_REQUEST;
    expect(code({ ...withoutKey, alc: lkh })).toBe("ok");
    expect(code({ ...withoutKey, alc: lkh, lkh })).toBe("malformed");
    expect(code(withoutKey)).toBe("malformed");
  });

  test("takeover is a boolean inside the request", () => {
    expect(code({ ...ACTIVATION_REQUEST, takeover: "true" })).toBe("malformed");
    expect(claimsCode(refreshRequestSchema, { ...REFRESH_REQUEST, takeover: 1 }, REFRESH_REQUEST_TYP)).toBe(
      "malformed",
    );
  });

  test("labels have at most 8 pairs with printable values of up to 64 bytes", () => {
    const labels = (count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_, index) => [`k${index}`, "v"]));
    expect(code({ ...ACTIVATION_REQUEST, labels: labels(8) })).toBe("ok");
    expect(code({ ...ACTIVATION_REQUEST, labels: labels(9) })).toBe("too_large");
    expect(code({ ...ACTIVATION_REQUEST, labels: { profile: "x".repeat(64) } })).toBe("ok");
    expect(code({ ...ACTIVATION_REQUEST, labels: { profile: "x".repeat(65) } })).toBe("too_large");
    expect(code({ ...ACTIVATION_REQUEST, labels: { profile: "é" } })).toBe("malformed");
  });

  test("usage has at most 32 non negative counters, hostname 253 bytes and version 64 printable", () => {
    const usage = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`u${index}`, 1]));
    expect(code({ ...ACTIVATION_REQUEST, usage: usage(32) })).toBe("ok");
    expect(code({ ...ACTIVATION_REQUEST, usage: usage(33) })).toBe("too_large");
    expect(code({ ...ACTIVATION_REQUEST, usage: { seats: -1 } })).toBe("malformed");
    expect(code({ ...ACTIVATION_REQUEST, hostname: "h".repeat(253) })).toBe("ok");
    expect(code({ ...ACTIVATION_REQUEST, hostname: "h".repeat(254) })).toBe("too_large");
    expect(code({ ...ACTIVATION_REQUEST, version: "v".repeat(65) })).toBe("too_large");
    expect(code({ ...ACTIVATION_REQUEST, version: "1.0\n" })).toBe("malformed");
  });

  test("a trial request returns only to https or a loopback http URL", () => {
    const trial = (returnUrl: string) =>
      claimsCode(trialRequestSchema, { ...TRIAL_REQUEST, returnUrl }, TRIAL_REQUEST_TYP);
    expect(trial("https://app.acme.com/license")).toBe("ok");
    expect(trial("http://127.0.0.1:3000")).toBe("ok");
    expect(trial("http://app.acme.com/license")).toBe("malformed");
    expect(trial("https://user@app.acme.com")).toBe("malformed");
  });
});

describe("source URL grammar (F 5.3)", () => {
  test("https with a lowercase host, optional port and base path, or loopback http", () => {
    for (const url of [
      "https://licenses.acme.com",
      "https://acme.com/licensing",
      "https://acme.com:8443/a/b~c",
      "https://acme.com:65535",
      "http://localhost",
      "http://[::1]:8080",
      "http://127.0.0.1/base",
    ]) {
      expect({ url, ok: isSourceUrl(url) }).toEqual({ url, ok: true });
    }
    for (const url of [
      "https://acme.com/",
      "https://acme.com.",
      "https://Acme.com",
      "https://acme.com:08080",
      "https://acme.com:65536",
      "https://acme.com:0",
      "https://user:pass@acme.com",
      "https://acme.com/a?b",
      "https://acme.com/a#b",
      "https://acme.com/a%20b",
      "https://acme.com/a\\b",
      "http://acme.com",
      "ftp://acme.com",
      `https://acme.com/${"a".repeat(2048)}`,
    ]) {
      expect({ url, ok: isSourceUrl(url) }).toEqual({ url, ok: false });
    }
  });
});

describe("artifact manifest (F 4.13)", () => {
  const code = (payload: unknown) => claimsCode(artifactManifestClaimsSchema, payload, ARTIFACT_MANIFEST_TYP);
  const file = (path: string) => ({ path, size: 1, sha256: SHA256 });

  test("the spec 08 example with a platform per file validates", () => {
    expect(code({ ...MANIFEST_EXAMPLE, files: [{ ...file("app-linux-amd64.tar.gz"), platform: "linux-amd64" }] })).toBe(
      "ok",
    );
  });

  test("pub is required, nbf is optional and a grace claim is not part of the manifest", () => {
    const { pub: _pub, ...withoutPub } = MANIFEST_EXAMPLE;
    expect(code(withoutPub)).toBe("malformed");
    expect(code({ ...MANIFEST_EXAMPLE, nbf: 1795000000 })).toBe("ok");
    expect(artifactManifestClaimsSchema.parse({ ...MANIFEST_EXAMPLE, grace: 86400 })).not.toHaveProperty("grace");
  });

  test("sub is a release id with the art_ prefix and a ULID", () => {
    expect(code({ ...MANIFEST_EXAMPLE, sub: "lic_01JC0Q2M4X8Z3D5F6G7H8J9K0M" })).toBe("malformed");
    expect(code({ ...MANIFEST_EXAMPLE, sub: "art_01JC0" })).toBe("malformed");
  });

  test("paths are installable on every platform, as the verifier requires", () => {
    for (const path of ["CON", "bin/nul.txt", "com1.exe", "a.", "...", `${"a/".repeat(512)}b`]) {
      expect({ path, code: code({ ...MANIFEST_EXAMPLE, files: [file(path)] }) }).toEqual({ path, code: "malformed" });
    }
    expect(code({ ...MANIFEST_EXAMPLE, files: [file(`console/${"a/".repeat(507)}bc`)] })).toBe("ok");
  });

  test("files are at most 256 with safe, case-insensitively unique paths", () => {
    const files = (count: number) => Array.from({ length: count }, (_, index) => file(`f${index}`));
    expect(code({ ...MANIFEST_EXAMPLE, files: files(256) })).toBe("ok");
    expect(code({ ...MANIFEST_EXAMPLE, files: files(257) })).toBe("too_large");
    for (const path of ["../x", "a/../b", "./a", "..\\x", "C:", "/abs", "a//b", "a/"]) {
      expect({ path, code: code({ ...MANIFEST_EXAMPLE, files: [file(path)] }) }).toEqual({ path, code: "malformed" });
    }
    expect(code({ ...MANIFEST_EXAMPLE, files: [file("bin/App"), file("bin/app")] })).toBe("malformed");
    expect(code({ ...MANIFEST_EXAMPLE, files: [{ ...file("a"), sha256: SHA256.toUpperCase() }] })).toBe("malformed");
  });

  test("name and channel are slugs", () => {
    expect(code({ ...MANIFEST_EXAMPLE, name: "Cli" })).toBe("malformed");
    expect(code({ ...MANIFEST_EXAMPLE, channel: "stable/beta" })).toBe("malformed");
  });
});

describe("brand and emission report (F 5.6)", () => {
  test("a brand version is a positive integer and assets point to safe paths", () => {
    expect(claimsCode(brandClaimsSchema, { ...BRAND_EXAMPLE, ver: 0 }, BRAND_TYP)).toBe("malformed");
    expect(
      claimsCode(
        brandClaimsSchema,
        { ...BRAND_EXAMPLE, assets: [{ kind: "logo", path: "../logo.svg", sha256: SHA256 }] },
        BRAND_TYP,
      ),
    ).toBe("malformed");
  });

  test("an emission report period is a calendar month", () => {
    const code = (period: string) =>
      claimsCode(emissionReportClaimsSchema, { ...EMISSION_REPORT_EXAMPLE, period }, EMISSION_REPORT_TYP);
    expect(code("2026-01")).toBe("ok");
    expect(code("2026-13")).toBe("malformed");
    expect(code("2026-1")).toBe("malformed");
  });
});

describe("bundle and MK-SIG1 constants (F 4.6, 4.8)", () => {
  test("the bundle prefix, separator and leaf typs", () => {
    expect(`${BUNDLE_PREFIX}${BUNDLE_SEPARATOR}`).toBe("mkb1~");
    expect([...BUNDLE_LEAF_TYPS]).toEqual(["license+jwt", "brand+jwt", "emission-report+jwt", "artifact-manifest+jwt"]);
  });

  test("the six signed headers parse into the canon fields", () => {
    expect(Object.values(INSTANCE_HEADERS)).toEqual([
      "Marquekey-Instance-Key",
      "Marquekey-Instance-License",
      "Marquekey-Instance-Timestamp",
      "Marquekey-Instance-Nonce",
      "Marquekey-Instance-Signature",
      "Marquekey-Instance-Epoch",
    ]);
    const headers = {
      key: JKT,
      license: "lic_01JB7R1N8C",
      timestamp: "1795000000",
      nonce: NONCE,
      signature: SIGNATURE,
      epoch: "0",
    };
    expect(instanceSignatureSchema.parse(headers)).toEqual({ ...headers, timestamp: 1795000000, epoch: 0 });
    for (const [key, value] of [
      ["epoch", "01"],
      ["epoch", "-1"],
      ["timestamp", "1e9"],
      ["timestamp", "9007199254740992"],
      ["nonce", NONCE.slice(1)],
      ["signature", SIGNATURE.slice(1)],
    ]) {
      expect({ key, ok: instanceSignatureSchema.safeParse({ ...headers, [key as string]: value }).success }).toEqual({
        key,
        ok: false,
      });
    }
    const canon = {
      method: "POST",
      target: "/v1/instance/refresh?x=1",
      license: "lic_01JB7R1N8C",
      jkt: JKT,
      epoch: 0,
      timestamp: 1795000000,
      nonce: NONCE,
      bodySha256: SHA256,
    };
    expect(instanceRequestCanonSchema.safeParse(canon).success).toBe(true);
    expect(instanceRequestCanonSchema.safeParse({ ...canon, method: "post" }).success).toBe(false);
    expect(instanceRequestCanonSchema.safeParse({ ...canon, target: "/api/v1/instance/refresh" }).success).toBe(false);
  });
});
