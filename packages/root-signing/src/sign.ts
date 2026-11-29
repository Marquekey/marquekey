import {
  ANY_FEATURE,
  BRAND_TYP,
  type BrandClaims,
  brandClaimsSchema,
  EMISSION_REPORT_TYP,
  type EmissionReportClaims,
  emissionReportClaimsSchema,
  FORMAT_LIMITS,
  issuerClaimsSchema,
  JWS_ALG,
} from "@marquekey/format/schemas";
import {
  type CertificateClaims,
  COMPOSITE_LENGTHS,
  type CompositeJwk,
  createIssuerRequest,
  FormatError,
  formatBundle,
  type IssuerCapability,
  type IssuerRequestWant,
  OFFLINE_NBF_BACKDATE_SECONDS,
  parseBundle,
  parseCompactJws,
  type RevokedIssuer,
  type SigningKey,
  signCertificate,
  signComposite,
  signRevocation,
  verifyCompactJws,
} from "@marquekey/format/sign";
import {
  type IssuerRequestClaims,
  verifyIssuerCertificate,
  verifyIssuerRequest,
  verifyRevocationList,
} from "@marquekey/format/verify";
import { SECONDS } from "@marquekey/platform/time";
import { bytesOf, decodeRootPublicKey, keyId, type RootMode, RootSigningError } from "./keys.ts";
import { type RootSigner, rootKidOf } from "./root-key.ts";

const CERTIFICATE_NBF_BACKDATE_SECONDS = SECONDS.day;
export const UNLIMITED_ACTIVATIONS = 1_000_000_000;
export const REVOCATION_ENTRIES_MAX = FORMAT_LIMITS.revocationEntries;
const ISSUER_TYP = "issuer+jwt";
const JWS_DOMAIN = "jws:v1";
const REVOCATION_TYP = "revocation+jwt";

export interface CertificatePolicy {
  cap: IssuerCapability[];
  features: string[];
  limits: Record<string, number>;
  mdl: number;
  mac: number;
}

const ISSUER_CAPABILITIES: readonly IssuerCapability[] = ["license.issue", "artifact.sign"];

export function issuerPolicy(maxDocumentDays: number): CertificatePolicy {
  return {
    cap: [...ISSUER_CAPABILITIES],
    features: [ANY_FEATURE],
    limits: {},
    mdl: maxDocumentDays * SECONDS.day,
    mac: UNLIMITED_ACTIVATIONS,
  };
}

export const RESELLER_CAPABILITIES: readonly IssuerCapability[] = ["license.issue", "report.sign"];

export function resellerCertificatePolicy(ceiling: Omit<CertificatePolicy, "cap">): CertificatePolicy {
  return { cap: [...RESELLER_CAPABILITIES], ...ceiling };
}

const DISTRIBUTION_CAPABILITY: IssuerCapability = "brand.sign";

export function distributionPolicy(lifetimeSeconds: number): CertificatePolicy {
  return { cap: [DISTRIBUTION_CAPABILITY], features: [], limits: {}, mdl: lifetimeSeconds, mac: 1 };
}

export interface SignCertificateInput {
  product: string;
  request: string;
  policy: CertificatePolicy;
  now: number;
  lifetimeSeconds: number;
  graceSeconds: number;
  certified?: ReadonlyMap<string, string | null>;
  revoked?: ReadonlySet<string>;
  newSub: () => string;
  forceSub?: boolean;
  name?: string;
}

export interface SignedCertificate {
  token: string;
  claims: CertificateClaims;
}

export function issuerRequestFor(input: {
  key: { jwk: CompositeJwk; signingKey: SigningKey };
  product: string;
  mode: RootMode;
  sub?: string;
  want: IssuerRequestWant;
  now: number;
}): Promise<string> {
  return createIssuerRequest({
    key: { jwk: input.key.jwk, privateKey: input.key.signingKey },
    product: input.product,
    mode: input.mode,
    now: input.now,
    ...(input.sub === undefined ? {} : { sub: input.sub }),
    want: input.want,
  }).then((created) => created.token);
}

export async function readIssuerRequest(
  token: string,
  expected: { product: string; mode: RootMode; now: number },
): Promise<IssuerRequestClaims> {
  try {
    return (await verifyIssuerRequest(token, expected)).claims;
  } catch {
    throw new RootSigningError("invalid_request", "the issuer request is not valid for this root");
  }
}

function ceilingFeatures(policy: readonly string[], want: readonly string[]): string[] {
  if (policy.includes(ANY_FEATURE)) {
    return [...want];
  }
  if (want.includes(ANY_FEATURE)) {
    return [...policy];
  }
  return want.filter((feature) => policy.includes(feature));
}

function ceilingLimits(policy: Record<string, number>, want: Record<string, number>): Record<string, number> {
  const limits: Record<string, number> = { ...want };
  for (const [key, max] of Object.entries(policy)) {
    limits[key] = Math.min(max, want[key] ?? max);
  }
  return Object.fromEntries(Object.entries(limits).sort(([a], [b]) => (a < b ? -1 : 1)));
}

function isTaken(input: SignCertificateInput, sub: string): boolean {
  return (input.certified?.has(sub) ?? false) || (input.revoked?.has(sub) ?? false);
}

async function isSameKey(input: SignCertificateInput, sub: string, key: CompositeJwk): Promise<boolean> {
  const certifiedKey = input.certified?.get(sub) ?? null;
  return certifiedKey !== null && !(input.revoked?.has(sub) ?? false) && certifiedKey === (await keyId(key));
}

async function issuerSubOf(input: SignCertificateInput, request: { sub?: string; jwk: CompositeJwk }): Promise<string> {
  const requested = request.sub;
  if (requested !== undefined && (!isTaken(input, requested) || (await isSameKey(input, requested, request.jwk)))) {
    return requested;
  }
  if (requested !== undefined && input.forceSub) {
    throw new RootSigningError("issuer_sub_taken", `the issuer id ${requested} is already certified`);
  }
  for (;;) {
    const candidate = input.newSub();
    if (!isTaken(input, candidate)) {
      return candidate;
    }
  }
}

export async function signIssuerCertificate(root: RootSigner, input: SignCertificateInput): Promise<SignedCertificate> {
  const request = await readIssuerRequest(input.request, { product: input.product, mode: root.mode, now: input.now });
  const { want } = request;
  const name = input.name ?? request.name;
  const claims: CertificateClaims = {
    iss: root.kid,
    sub: await issuerSubOf(input, request),
    aud: input.product,
    mod: root.mode,
    cnf: { jwk: request.jwk },
    iat: input.now,
    nbf: input.now - CERTIFICATE_NBF_BACKDATE_SECONDS,
    exp: input.now + input.lifetimeSeconds,
    grace: input.graceSeconds,
    cap: input.policy.cap.filter((capability) => want.cap.includes(capability)),
    features: ceilingFeatures(input.policy.features, want.features),
    limits: ceilingLimits(input.policy.limits, want.limits),
    mdl: Math.min(input.policy.mdl, want.mdl),
    mac: Math.min(input.policy.mac, want.mac),
    ...(name === undefined ? {} : { name }),
  };
  const token = await signCertificate(claims, root.signingKey);
  await verifyCompactJws(token, ISSUER_TYP, bytesOf(decodeRootPublicKey(root.publicKey).jwk));
  return { token, claims };
}

export async function reissueIssuerCertificate(
  root: RootSigner,
  input: {
    product: string;
    sub: string;
    jwk: CompositeJwk;
    policy: CertificatePolicy;
    now: number;
    lifetimeSeconds: number;
    graceSeconds: number;
    name?: string | undefined;
  },
): Promise<SignedCertificate> {
  const claims: CertificateClaims = {
    iss: root.kid,
    sub: input.sub,
    aud: input.product,
    mod: root.mode,
    cnf: { jwk: input.jwk },
    iat: input.now,
    nbf: input.now - CERTIFICATE_NBF_BACKDATE_SECONDS,
    exp: input.now + input.lifetimeSeconds,
    grace: input.graceSeconds,
    cap: input.policy.cap,
    features: input.policy.features,
    limits: input.policy.limits,
    mdl: input.policy.mdl,
    mac: input.policy.mac,
    ...(input.name === undefined ? {} : { name: input.name }),
  };
  const token = await signCertificate(claims, root.signingKey);
  await verifyCompactJws(token, ISSUER_TYP, bytesOf(decodeRootPublicKey(root.publicKey).jwk));
  return { token, claims };
}

export async function readCertificate(
  token: string,
  expected: { product: string; publicKey: string; now: number },
): Promise<CertificateClaims> {
  try {
    return await verifyIssuerCertificate(token, {
      product: expected.product,
      roots: [expected.publicKey],
      now: expected.now,
    });
  } catch {
    throw new RootSigningError("invalid_request", "the certificate is not signed by this root for this product");
  }
}

export async function readDistributionCertificate(
  token: string,
  expected: { product: string; publicKey: string },
): Promise<CertificateClaims> {
  const root = decodeRootPublicKey(expected.publicKey);
  const claims = await verifyCompactJws(token, ISSUER_TYP, bytesOf(root.jwk))
    .then(({ payload }) => issuerClaimsSchema.parse(payload))
    .catch(() => {
      throw new RootSigningError("invalid_request", "the certificate is not a distribution certificate of this root");
    });
  const isOwnCapability = claims.cap.length === 1 && claims.cap[0] === DISTRIBUTION_CAPABILITY;
  if (!isOwnCapability || claims.aud !== expected.product || claims.mod !== root.mode) {
    throw new RootSigningError("invalid_request", "this is not a distribution certificate of this product");
  }
  return claims as CertificateClaims;
}

export interface BrandAsset {
  kind: string;
  path: string;
  sha256: string;
}

export interface BrandContent {
  sub: string;
  ver: number;
  brand: Record<string, unknown>;
  assets: BrandAsset[];
}

export interface BrandDocumentInput extends BrandContent {
  kid: string;
  product: string;
  mode: RootMode;
  now: number;
  exp: number;
  verifyWith: CompositeJwk;
}

const ENCODE_CHECK_ISSUER = "dis_00000000000000000000000000";
const ENCODE_CHECK_AT = 1_792_310_400;

function encodedPart(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function signingInputOf(typ: string, kid: string, claims: unknown): string {
  return `${encodedPart({ alg: JWS_ALG, typ, kid })}.${encodedPart(claims)}`;
}

function brandSigningInput(kid: string, claims: BrandClaims): string {
  return signingInputOf(BRAND_TYP, kid, claims);
}

function brandClaimsOf(input: Omit<BrandDocumentInput, "verifyWith">): BrandClaims {
  return brandClaimsSchema.parse({
    iss: input.kid,
    aud: input.product,
    mod: input.mode,
    sub: input.sub,
    ver: input.ver,
    iat: input.now,
    nbf: input.now - OFFLINE_NBF_BACKDATE_SECONDS,
    exp: input.exp,
    brand: input.brand,
    assets: input.assets,
  });
}

export function assertBrandEncodes(input: Omit<BrandDocumentInput, "kid" | "now" | "exp" | "verifyWith">): void {
  const claims = brandClaimsOf({ ...input, kid: ENCODE_CHECK_ISSUER, now: ENCODE_CHECK_AT, exp: ENCODE_CHECK_AT + 1 });
  const signature = "A".repeat(COMPOSITE_LENGTHS.signature);
  parseCompactJws(`${brandSigningInput(ENCODE_CHECK_ISSUER, claims)}.${signature}`, BRAND_TYP);
}

export async function signBrandDocument(
  signingKey: SigningKey,
  input: BrandDocumentInput,
): Promise<{ token: string; claims: BrandClaims }> {
  const claims = brandClaimsOf(input);
  const signingInput = brandSigningInput(input.kid, claims);
  const signature = await signComposite(signingKey, JWS_DOMAIN, new TextEncoder().encode(signingInput));
  const token = `${signingInput}.${signature}`;
  await verifyCompactJws(token, BRAND_TYP, bytesOf(input.verifyWith));
  return { token, claims: brandClaimsSchema.parse(parseCompactJws(token, BRAND_TYP).payload) };
}

export async function readBrandDocument(token: string, issuer: { jwk: CompositeJwk }): Promise<BrandClaims> {
  const { payload } = await verifyCompactJws(token, BRAND_TYP, bytesOf(issuer.jwk));
  return brandClaimsSchema.parse(payload);
}

export function brandIssuerOf(token: string): string {
  return brandClaimsSchema.parse(parseCompactJws(token, BRAND_TYP).payload).iss;
}

export function brandBundleOf(certificate: string, token: string): string {
  return formatBundle({ leafTyp: BRAND_TYP, certificate, leaf: token });
}

export interface EmissionReportInput {
  kid: string;
  product: string;
  mode: RootMode;
  sub: string;
  period: string;
  data: Record<string, unknown>;
  now: number;
  verifyWith: CompositeJwk;
}

export async function signEmissionReport(signingKey: SigningKey, input: EmissionReportInput): Promise<string> {
  const claims = emissionReportClaimsSchema.parse({
    iss: input.kid,
    aud: input.product,
    mod: input.mode,
    sub: input.sub,
    iat: input.now,
    period: input.period,
    data: input.data,
  });
  const signingInput = signingInputOf(EMISSION_REPORT_TYP, input.kid, claims);
  const signature = await signComposite(signingKey, JWS_DOMAIN, new TextEncoder().encode(signingInput));
  const token = `${signingInput}.${signature}`;
  parseCompactJws(token, EMISSION_REPORT_TYP);
  await verifyCompactJws(token, EMISSION_REPORT_TYP, bytesOf(input.verifyWith));
  return token;
}

export function emissionBundleOf(certificate: string, token: string): string {
  return formatBundle({ leafTyp: EMISSION_REPORT_TYP, certificate, leaf: token });
}

export function emissionEnvelopeOf(bundle: string): { kid: string; period: unknown } | null {
  try {
    const { leaf } = parseBundle(bundle, EMISSION_REPORT_TYP);
    const { header, payload } = parseCompactJws(leaf, EMISSION_REPORT_TYP);
    return { kid: header.kid, period: payload.period };
  } catch (error) {
    if (error instanceof FormatError) {
      return null;
    }
    throw error;
  }
}

async function rootsOfCertificate(certificate: string, roots: readonly string[]): Promise<string[]> {
  const { kid } = parseCompactJws(certificate, ISSUER_TYP).header;
  const kids = await Promise.all(roots.map((publicKey) => rootKidOf(publicKey)));
  const matching = roots.filter((_, index) => kids[index] === kid);
  if (matching.length === 0) {
    throw new FormatError("unknown_root");
  }
  return matching;
}

export async function readEmissionReport(
  bundle: string,
  expected: { product: string; roots: readonly string[]; now: number },
): Promise<{ claims: EmissionReportClaims; issuer: CertificateClaims }> {
  const { certificate, leaf } = parseBundle(bundle, EMISSION_REPORT_TYP);
  const issuer = await verifyIssuerCertificate(certificate, {
    product: expected.product,
    roots: await rootsOfCertificate(certificate, expected.roots),
    now: expected.now,
  });
  if (!issuer.cap.includes("report.sign")) {
    throw new FormatError("issuer_capability_missing");
  }
  const { header, payload } = await verifyCompactJws(leaf, EMISSION_REPORT_TYP, bytesOf(issuer.cnf.jwk));
  const parsed = emissionReportClaimsSchema.safeParse(payload);
  if (!parsed.success || parsed.data.iss !== header.kid || parsed.data.iss !== issuer.sub) {
    throw new FormatError("malformed");
  }
  if (parsed.data.aud !== issuer.aud) {
    throw new FormatError("wrong_audience");
  }
  if (parsed.data.mod !== issuer.mod) {
    throw new FormatError("mode_mismatch");
  }
  return { claims: parsed.data, issuer };
}

function nextRevocationSeq(previous: number | null, now: number): number {
  return Math.max(previous === null ? 0 : previous + 1, now);
}

export async function signRevocationList(
  root: RootSigner,
  input: { product: string; previousSeq: number | null; revoked: readonly RevokedIssuer[]; now: number },
): Promise<{ token: string; seq: number }> {
  if (input.revoked.length > REVOCATION_ENTRIES_MAX) {
    throw new RootSigningError("invalid_request", `a revocation list holds at most ${REVOCATION_ENTRIES_MAX} issuers`);
  }
  const seq = nextRevocationSeq(input.previousSeq, input.now);
  const revoked = [...input.revoked].sort((a, b) => Number(a.kid > b.kid) - Number(a.kid < b.kid));
  const token = await signRevocation(
    { iss: root.kid, aud: input.product, mod: root.mode, iat: input.now, seq, revoked },
    root.signingKey,
  );
  await verifyCompactJws(token, REVOCATION_TYP, bytesOf(decodeRootPublicKey(root.publicKey).jwk));
  return { token, seq };
}

export interface RevocationList {
  seq: number;
  iat: number;
  revoked: RevokedIssuer[];
}

export async function readRevocationList(
  token: string,
  expected: { product: string; mode: RootMode; publicKey: string },
): Promise<RevocationList> {
  const invalid = () =>
    new RootSigningError("invalid_request", "the revocation list is not signed by this root for this product");
  const verification = await verifyRevocationList(token, {
    product: expected.product,
    roots: [expected.publicKey],
    mod: expected.mode,
  }).catch(() => null);
  const stored = verification ? Object.values(verification.revocations) : [];
  if (!verification || verification.warnings.length > 0 || stored.length !== 1 || stored[0]?.token !== token) {
    throw invalid();
  }
  const { payload } = await verifyCompactJws(
    token,
    REVOCATION_TYP,
    bytesOf(decodeRootPublicKey(expected.publicKey).jwk),
  );
  const revoked = Array.isArray(payload.revoked) ? (payload.revoked as unknown as RevokedIssuer[]) : [];
  return {
    seq: Number(payload.seq),
    iat: Number(payload.iat),
    revoked: revoked.map(({ kid, at }) => ({ kid, at })),
  };
}
