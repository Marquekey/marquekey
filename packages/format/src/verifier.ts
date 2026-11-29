import { type ArtifactManifestClaims, verifyArtifactManifest } from "./artifact-manifest.ts";
import { type BrandClaims, verifyBrand } from "./brand.ts";
import { parseBundle } from "./bundle.ts";
import { type CertificateClaims, type VerifiedCertificate, verifyCertificate } from "./certificate.ts";
import { currentTime, fail } from "./claims.ts";
import { resolveVerifierConfig, type VerifierConfig } from "./config.ts";
import {
  ARTIFACT_MANIFEST_TYP,
  ARTIFACT_SLUG,
  BASE64URL_32_BYTES,
  BRAND_TYP,
  type BundleLeafTyp,
  DOCUMENT_MODES,
  type DocumentMode,
  ISSUER_ID,
  type IssuerCapability,
  isCounter,
  isId,
  isJsonObject,
  LICENSE_TYP,
} from "./grammar.ts";
import type { LeafContext } from "./leaf.ts";
import { evaluateLicense, type LicenseClaims, type LicenseStatus, verifyLicense } from "./license.ts";
import { type RevocationClaims, type RevocationVerifierConfig, verifyRevocation } from "./revocation.ts";
import {
  assertNotStale,
  bindToRequest,
  type DocumentMemory,
  type DocumentStatus,
  EMPTY_DOCUMENT_MEMORY,
  evaluateDocumentState,
  isBoundTo,
  observeClock,
  RECENT_REQS_MAX,
  rememberDocument,
} from "./state.ts";
import { FormatError, type VerifierWarning } from "./verifier-errors.ts";

export interface StoredRevocation {
  seq: number;
  token: string;
}

export type StoredRevocations = Readonly<Record<string, StoredRevocation>>;

export interface ArtifactManifestVerifierOptions extends VerifierConfig {
  revokedIssuers?: readonly string[];
  now?: number;
  revocations?: StoredRevocations;
  memory?: DocumentMemory;
  installed?: boolean;
}

export interface BundleVerifierOptions extends ArtifactManifestVerifierOptions {
  fromFile?: boolean;
}

export interface BrandVerifierOptions extends VerifierConfig {
  revokedIssuers?: readonly string[];
  now?: number;
  revocations?: StoredRevocations;
}

export interface RevocationListOptions {
  product: string;
  roots: readonly string[];
  mod: DocumentMode;
  revocations?: StoredRevocations;
}

export interface RevocationListVerification {
  revoked: string[];
  revocations: Record<string, StoredRevocation>;
  warnings: VerifierWarning[];
}

interface ChainResult {
  certificate: CertificateClaims;
  warnings: VerifierWarning[];
  memory: DocumentMemory;
  revocations: Record<string, StoredRevocation>;
}

export interface BundleVerification extends LicenseStatus, ChainResult {
  license: LicenseClaims;
}

export interface ArtifactManifestVerification extends DocumentStatus, ChainResult {
  manifest: ArtifactManifestClaims;
}

export interface BrandVerification extends DocumentStatus, ChainResult {
  brand: BrandClaims;
}

interface LeafRules<Claims extends LeafClaims, Status extends DocumentStatus> {
  typ: BundleLeafTyp;
  capability: IssuerCapability;
  req: (claims: Claims) => string | undefined;
  verify: (
    token: string,
    certificate: VerifiedCertificate,
    context: LeafContext,
  ) => Promise<{ claims: Claims; warnings: VerifierWarning[] }>;
  assertNotStale: (claims: Claims, memory: DocumentMemory) => void;
  evaluate: (input: {
    certificate: VerifiedCertificate;
    leaf: { claims: Claims; warnings: VerifierWarning[] };
    revokedIssuers: ReadonlySet<string>;
    memory: DocumentMemory;
    now: number;
  }) => Status;
  remember: (memory: DocumentMemory, claims: Claims) => DocumentMemory;
}

interface LeafClaims {
  mod: DocumentMode;
  iat: number;
}

interface RevocationList {
  claims: RevocationClaims;
  token: string;
}

function isChannelName(key: string): boolean {
  const [channel = "", name = "", ...rest] = key.split("/");
  return rest.length === 0 && ARTIFACT_SLUG.test(channel) && ARTIFACT_SLUG.test(name);
}

function isRecentReqs(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length <= RECENT_REQS_MAX &&
    value.every((fingerprint) => typeof fingerprint === "string" && BASE64URL_32_BYTES.test(fingerprint))
  );
}

function isMemory(value: unknown): value is DocumentMemory {
  if (!isJsonObject(value) || !isCounter(value.maxIat) || !isJsonObject(value.maxIatBySub)) {
    return false;
  }
  if (value.maxSeenNow !== undefined && !isCounter(value.maxSeenNow)) {
    return false;
  }
  const { maxIatBySub, maxPubByChannelName = {}, recentReqs = [] } = value;
  if (!isJsonObject(maxPubByChannelName) || !isRecentReqs(recentReqs)) {
    return false;
  }
  const isIatBySub = Object.entries(maxIatBySub).every(([sub, iat]) => isId(sub) && isCounter(iat));
  return isIatBySub && Object.entries(maxPubByChannelName).every(([key, pub]) => isChannelName(key) && isCounter(pub));
}

function isStoredRevocations(value: unknown): value is StoredRevocations {
  if (!isJsonObject(value)) {
    return false;
  }
  return Object.entries(value).every(
    ([rootKid, stored]) =>
      BASE64URL_32_BYTES.test(rootKid) &&
      isJsonObject(stored) &&
      isCounter(stored.seq) &&
      typeof stored.token === "string",
  );
}

async function listOf(token: string, config: RevocationVerifierConfig): Promise<RevocationClaims | undefined> {
  try {
    return await verifyRevocation(token, config);
  } catch {
    return undefined;
  }
}

async function revocationsByRoot(input: {
  stored: StoredRevocations;
  bundled: string | undefined;
  config: RevocationVerifierConfig;
  rootKids: ReadonlySet<string>;
  warnings: Set<VerifierWarning>;
}): Promise<Map<string, RevocationList>> {
  const { stored, bundled, config, rootKids, warnings } = input;
  const byRoot = new Map<string, RevocationList>();
  for (const [rootKid, { token }] of Object.entries(stored)) {
    if (!rootKids.has(rootKid)) {
      continue;
    }
    const claims = await listOf(token, config);
    if (claims === undefined || claims.iss !== rootKid) {
      warnings.add("revocation_ignored");
      continue;
    }
    byRoot.set(rootKid, { claims, token });
  }
  if (bundled === undefined) {
    return byRoot;
  }
  const claims = await listOf(bundled, config);
  if (claims === undefined) {
    warnings.add("revocation_ignored");
    return byRoot;
  }
  if (claims.seq > (byRoot.get(claims.iss)?.claims.seq ?? -1)) {
    byRoot.set(claims.iss, { claims, token: bundled });
  }
  return byRoot;
}

function revokedBy(byRoot: Map<string, RevocationList>, mod: DocumentMode, staticList: readonly string[]): Set<string> {
  const revoked = new Set(staticList);
  for (const { claims } of byRoot.values()) {
    if (claims.mod !== mod) {
      continue;
    }
    for (const entry of claims.revoked) {
      revoked.add(entry.kid);
    }
  }
  return revoked;
}

function storedOf(byRoot: Map<string, RevocationList>): Record<string, StoredRevocation> {
  return Object.fromEntries([...byRoot].map(([rootKid, { claims, token }]) => [rootKid, { seq: claims.seq, token }]));
}

function formatChannelName(claims: Pick<ArtifactManifestClaims, "channel" | "name">): string {
  return `${claims.channel}/${claims.name}`;
}

function readStoredPub(memory: DocumentMemory, key: string): number | undefined {
  const stored = memory.maxPubByChannelName ?? {};
  return Object.hasOwn(stored, key) ? stored[key] : undefined;
}

const LICENSE_RULES: LeafRules<LicenseClaims, LicenseStatus> = {
  typ: LICENSE_TYP,
  capability: "license.issue",
  req: (claims) => claims.req,
  verify: verifyLicense,
  assertNotStale,
  evaluate: ({ leaf, ...context }) => evaluateLicense({ ...context, license: leaf }),
  remember: rememberDocument,
};

const ARTIFACT_MANIFEST_RULES: LeafRules<ArtifactManifestClaims, DocumentStatus> = {
  typ: ARTIFACT_MANIFEST_TYP,
  capability: "artifact.sign",
  req: () => undefined,
  verify: verifyArtifactManifest,
  assertNotStale: (claims, memory) => {
    const storedPub = readStoredPub(memory, formatChannelName(claims));
    if (storedPub !== undefined && claims.pub < storedPub) {
      throw new FormatError("stale_document");
    }
    assertNotStale(claims, memory);
  },
  evaluate: ({ certificate, leaf, ...context }) =>
    evaluateDocumentState({ ...context, document: { ...leaf.claims, grace: 0 }, issuer: certificate.claims }),
  remember: (memory, claims) => {
    const key = formatChannelName(claims);
    return {
      ...rememberDocument(memory, claims),
      maxPubByChannelName: {
        ...memory.maxPubByChannelName,
        [key]: Math.max(readStoredPub(memory, key) ?? 0, claims.pub),
      },
    };
  },
};

const BRAND_RULES: LeafRules<BrandClaims, DocumentStatus> = {
  typ: BRAND_TYP,
  capability: "brand.sign",
  req: () => undefined,
  verify: verifyBrand,
  assertNotStale,
  evaluate: ({ certificate, leaf, ...context }) =>
    evaluateDocumentState({ ...context, document: { ...leaf.claims, grace: 0 }, issuer: certificate.claims }),
  remember: rememberDocument,
};

function evaluateBound<Claims extends LeafClaims, Status extends DocumentStatus>(
  rules: LeafRules<Claims, Status>,
  input: Parameters<LeafRules<Claims, Status>["evaluate"]>[0] & { installed: boolean },
): { status: Status; memory: DocumentMemory } {
  const { installed, ...context } = input;
  const req = rules.req(context.leaf.claims);
  if (!installed && isBoundTo(context.memory, req)) {
    const bound = bindToRequest(context.memory, { iat: context.leaf.claims.iat, req });
    const status = rules.evaluate({ ...context, memory: bound });
    if (status.state.result !== "expired") {
      return { status, memory: bound };
    }
  }
  return { status: rules.evaluate(context), memory: context.memory };
}

async function verifyLeafBundle<Claims extends LeafClaims, Status extends DocumentStatus>(
  bundle: string,
  options: BundleVerifierOptions,
  build: { devRootAllowed: boolean },
  rules: LeafRules<Claims, Status>,
): Promise<Status & ChainResult & { leaf: Claims }> {
  if (!isJsonObject(options)) {
    fail("invalid_config");
  }
  const { product, roots, instance, devRoot, revokedIssuers = [], revocations = {} } = options;
  const { memory = EMPTY_DOCUMENT_MEMORY, installed = false, fromFile = false } = options;
  const now = currentTime(options.now);
  const isStaticList = Array.isArray(revokedIssuers) && revokedIssuers.every((kid) => ISSUER_ID.test(kid));
  const areFlags = typeof installed === "boolean" && typeof fromFile === "boolean";
  if (!isStaticList || !areFlags || !isMemory(memory) || !isStoredRevocations(revocations)) {
    fail("invalid_config");
  }
  if (rules.typ === LICENSE_TYP && (installed || fromFile) && instance === undefined) {
    fail("invalid_config");
  }
  const warnings = new Set<VerifierWarning>();
  const acceptsDevRoot = devRoot !== undefined && build.devRootAllowed;
  if (devRoot !== undefined && !acceptsDevRoot) {
    warnings.add("dev_root_ignored");
  }
  const config = await resolveVerifierConfig({
    product,
    roots,
    ...(instance === undefined ? {} : { instance }),
    ...(acceptsDevRoot ? { devRoot } : {}),
  });

  const parts = parseBundle(bundle, rules.typ);
  const certificate = await verifyCertificate(parts.certificate, {
    config,
    capability: rules.capability,
    now,
    installed,
  });
  const leaf = await rules.verify(parts.leaf, certificate, {
    config,
    now,
    installed,
    ...(fromFile ? { recentReqs: memory.recentReqs ?? [] } : {}),
  });
  for (const warning of [...certificate.warnings, ...leaf.warnings]) {
    warnings.add(warning);
  }

  const byRoot = await revocationsByRoot({
    stored: revocations,
    bundled: parts.revocation,
    config: { product, roots },
    rootKids: new Set(config.roots.map((root) => root.kid)),
    warnings,
  });
  const revoked = revokedBy(byRoot, leaf.claims.mod, revokedIssuers);

  if (!installed && !revoked.has(certificate.claims.sub)) {
    rules.assertNotStale(leaf.claims, memory);
  }
  const evaluated = evaluateBound(rules, { certificate, leaf, revokedIssuers: revoked, memory, now, installed });
  const { status } = evaluated;
  const kept = status.state.result === "expired" ? evaluated.memory : rules.remember(evaluated.memory, leaf.claims);
  return {
    ...status,
    leaf: leaf.claims,
    certificate: certificate.claims,
    warnings: [...warnings],
    memory: observeClock(kept, now, status.graceUntil),
    revocations: storedOf(byRoot),
  };
}

export async function verifyBundleWith(
  bundle: string,
  options: BundleVerifierOptions,
  build: { devRootAllowed: boolean },
): Promise<BundleVerification> {
  const { leaf, ...result } = await verifyLeafBundle(bundle, options, build, LICENSE_RULES);
  return { ...result, license: leaf };
}

export async function verifyArtifactManifestBundleWith(
  bundle: string,
  options: ArtifactManifestVerifierOptions,
  build: { devRootAllowed: boolean },
): Promise<ArtifactManifestVerification> {
  const { leaf, ...result } = await verifyLeafBundle(bundle, options, build, ARTIFACT_MANIFEST_RULES);
  return { ...result, manifest: leaf };
}

export async function verifyBrandBundleWith(
  bundle: string,
  options: BrandVerifierOptions,
  build: { devRootAllowed: boolean },
): Promise<BrandVerification> {
  const { leaf, ...result } = await verifyLeafBundle(bundle, options, build, BRAND_RULES);
  return { ...result, brand: leaf };
}

export async function verifyRevocationList(
  token: string,
  options: RevocationListOptions,
): Promise<RevocationListVerification> {
  if (!isJsonObject(options)) {
    fail("invalid_config");
  }
  const { product, roots, mod, revocations = {} } = options;
  if (typeof token !== "string" || !DOCUMENT_MODES.includes(mod) || !isStoredRevocations(revocations)) {
    fail("invalid_config");
  }
  const config = await resolveVerifierConfig({ product, roots });
  const warnings = new Set<VerifierWarning>();
  const byRoot = await revocationsByRoot({
    stored: revocations,
    bundled: token,
    config: { product, roots },
    rootKids: new Set(config.roots.map((root) => root.kid)),
    warnings,
  });
  return { revoked: [...revokedBy(byRoot, mod, [])], revocations: storedOf(byRoot), warnings: [...warnings] };
}
