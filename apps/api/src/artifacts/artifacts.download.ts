import type { ArtifactRelease } from "@marquekey/contracts/instance";
import type { LiveOrTest } from "@marquekey/contracts/primitives";
import { activations } from "@marquekey/db/activations";
import { type ArtifactDownloadVia, artifactDownloads, artifactFiles, artifacts } from "@marquekey/db/artifacts";
import { licenses } from "@marquekey/db/licenses";
import { products } from "@marquekey/db/products";
import { ANY_FEATURE } from "@marquekey/format/schemas";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { testOrLive } from "@marquekey/platform/modes";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { activationNotFound, storedIp } from "../activations/activations.service.ts";
import { recordEvent } from "../audit/audit.service.ts";
import { type CapabilityGate, capabilityGate } from "../capabilities/capabilities.service.ts";
import { rateLimitAddress } from "../infra/client-ip.ts";
import {
  type Actor,
  actorOf,
  type BaseDeps,
  type Deps,
  type Principal,
  type SignedInstance,
  scopeOf,
  type TenantScope,
  type Tx,
} from "../infra/context.ts";
import { withVendor } from "../infra/db.ts";
import { AppError } from "../infra/errors.ts";
import { servedSite, siteMode } from "../infra/host-routing.ts";
import { enforceRateLimit, perMinute } from "../infra/rate-limit.ts";
import { instanceSetting, vendorSetting } from "../infra/settings.ts";
import { documentTerms, type LicenseRow, licenseForDocument, termsMissing } from "../licenses/licenses.documents.ts";
import { visibleLicenses } from "../licenses/licenses.view.ts";
import { publicLinks } from "../links/links.service.ts";
import { assertPortalEnabled, type PortalRequest, portalBuyer, portalLicenseRow } from "../portal/portal.service.ts";
import type { CertificateCeiling } from "../trust/trust.service.ts";
import { type AccessDecision, evaluateAccess, type LicenseFacts, type MissingRule } from "./artifacts.access.ts";
import { bundleOf, variantFiles } from "./artifacts.manifest.ts";
import { assertVendorCredential } from "./artifacts.principal.ts";
import type { ArtifactFileRow, ArtifactRow } from "./artifacts.service.ts";
import {
  openLocal,
  presignRead,
  type ResolvedStorage,
  resolveStorage,
  statLocal,
  verifyLocalUrl,
} from "./artifacts.storage.ts";
import { variantOf } from "./artifacts.variants.ts";

const CAPABILITY = "distribution.artifacts";
const GATED = [CAPABILITY, "resellers.issuers"] as const;
const DEFAULT_CHANNEL = "stable";
const HOUR_SECONDS = 3_600;
const NO_RELEASE = defineMessage("release not found");
const NO_FILE = defineMessage("file not found");
const ANY_TERMS: CertificateCeiling = { cap: [], features: [ANY_FEATURE], limits: {}, mdl: 1, mac: 0, grace: 0 };
const LOCAL_STORAGE: ResolvedStorage = { kind: "local", verifiedAt: null, isDefault: true };

export interface ReleaseQuery {
  channel?: string | undefined;
  slug?: string | undefined;
  platform?: string | undefined;
}

type Reader = (rule: ArtifactRow, publishedAt: Date | null) => AccessDecision;

export interface RequestOrigin {
  host: string;
  hostname: string;
}

export async function upgradeUrlOf(deps: Deps, origin: RequestOrigin, scope: TenantScope): Promise<string | null> {
  const links = await publicLinks(deps, origin.host, origin.hostname, scope.productId, testOrLive(scope.mode)).catch(
    (error: unknown) => {
      if (error instanceof AppError) {
        return null;
      }
      throw error;
    },
  );
  return links?.buyUrl ?? links?.storeUrl ?? null;
}

async function notLicensed(deps: Deps, origin: RequestOrigin, scope: TenantScope, missing: MissingRule) {
  return new AppError(
    "artifact_not_licensed",
    defineMessage("the license does not meet the {rule} rule of this release"),
    { rule: missing },
    { missing, upgradeUrl: await upgradeUrlOf(deps, origin, scope) },
  );
}

function releaseWhere(scope: TenantScope, query: ReleaseQuery) {
  return and(
    eq(artifacts.vendorId, scope.vendorId),
    eq(artifacts.productId, scope.productId),
    eq(artifacts.mode, scope.mode),
    eq(artifacts.status, "published"),
    query.channel === undefined ? undefined : eq(artifacts.channel, query.channel),
    query.slug === undefined ? undefined : eq(artifacts.slug, query.slug),
  );
}

async function publishedReleases(tx: Tx, scope: TenantScope, query: ReleaseQuery) {
  const max = await instanceSetting(tx, "artifacts.instanceReleasesMax");
  const rows = await tx
    .select()
    .from(artifacts)
    .where(releaseWhere(scope, query))
    .orderBy(desc(artifacts.publishedAt), desc(artifacts.id))
    .limit(max);
  const files = await filesByRelease(
    tx,
    scope,
    rows.map((row) => row.id),
  );
  return rows.map((row) => ({ row, files: files.get(row.id) ?? [] }));
}

async function filesByRelease(tx: Tx, scope: TenantScope, ids: readonly string[]) {
  const byRelease = new Map<string, ArtifactFileRow[]>();
  if (ids.length === 0) {
    return byRelease;
  }
  const rows = await tx
    .select()
    .from(artifactFiles)
    .where(
      and(
        eq(artifactFiles.vendorId, scope.vendorId),
        eq(artifactFiles.productId, scope.productId),
        eq(artifactFiles.mode, scope.mode),
        inArray(artifactFiles.artifactId, [...ids]),
        isNull(artifactFiles.purgedAt),
      ),
    );
  for (const row of rows) {
    byRelease.set(row.artifactId, [...(byRelease.get(row.artifactId) ?? []), row]);
  }
  return byRelease;
}

function releaseOf(
  row: ArtifactRow,
  files: readonly ArtifactFileRow[],
  resellerId: string | null,
  platform: string | undefined,
): ArtifactRelease | null {
  const manifest = bundleOf(row, resellerId);
  const chosen = variantFiles(files, resellerId);
  if (manifest === null || chosen.length === 0) {
    return null;
  }
  if (platform !== undefined && !chosen.some((file) => file.platform === platform)) {
    return null;
  }
  return {
    manifest,
    files: chosen.map((file) => ({
      fileId: file.id as ArtifactRelease["files"][number]["fileId"],
      path: file.filename,
      platform: file.platform,
      size: file.size,
      sha256: file.sha256,
    })),
  };
}

async function factsOf(deps: Deps, tx: Tx, license: LicenseRow): Promise<LicenseFacts> {
  const { claims } = await documentTerms(deps, tx, license, ANY_TERMS);
  return {
    status: license.status,
    term: license.term,
    contractEndsAt: license.contractEndsAt,
    graceSeconds: claims.grace ?? 0,
    planId: license.planId,
    features: claims.features,
  };
}

function artifactGate(deps: Deps, vendorId: string) {
  return capabilityGate(deps, GATED, vendorId);
}

type Denied = { denied: MissingRule };

function isDenied(value: object): value is Denied {
  return "denied" in value;
}

async function readerOf(deps: Deps, tx: Tx, gate: CapabilityGate, license: LicenseRow): Promise<Reader> {
  const isLicensed = gate.status(CAPABILITY) === "enabled";
  const facts = await factsOf(deps, tx, license);
  const now = deps.now();
  return (row, publishedAt) => {
    if (!isLicensed && !row.access.public) {
      return { allowed: false, missing: "license" };
    }
    return evaluateAccess(row.access, facts, { publishedAt }, now);
  };
}

async function activeInstance(tx: Tx, signed: SignedInstance) {
  const [activation] = await tx
    .select({ status: activations.status, epoch: activations.epoch })
    .from(activations)
    .where(and(eq(activations.vendorId, signed.vendorId), eq(activations.id, signed.activationId)));
  if (activation?.status !== "active" || activation.epoch !== signed.epoch) {
    throw activationNotFound();
  }
  return licenseForDocument(tx, signed, "none");
}

function allowedReleases(
  listed: Awaited<ReturnType<typeof publishedReleases>>,
  reader: Reader,
  resellerId: string | null,
  platform: string | undefined,
) {
  const releases: ArtifactRelease[] = [];
  let firstDenied: MissingRule | null = null;
  for (const { row, files } of listed) {
    const release = releaseOf(row, files, resellerId, platform);
    if (release === null) {
      continue;
    }
    const decision = reader(row, row.publishedAt);
    if (decision.allowed) {
      releases.push(release);
    } else {
      firstDenied ??= decision.missing;
    }
  }
  return { releases, firstDenied };
}

export async function listInstanceArtifacts(deps: Deps, signed: SignedInstance, query: ReleaseQuery) {
  const gate = await artifactGate(deps, signed.vendorId);
  return deps.db.transaction(async (tx) => {
    const license = await activeInstance(tx, signed);
    const reader = await readerOf(deps, tx, gate, license);
    const listed = await publishedReleases(tx, scopeOf(signed), query);
    return { data: allowedReleases(listed, reader, variantOf(gate, license), query.platform).releases };
  });
}

export async function latestInstanceArtifact(
  deps: Deps,
  signed: SignedInstance,
  query: ReleaseQuery & { slug: string },
  origin: RequestOrigin,
) {
  const gate = await artifactGate(deps, signed.vendorId);
  const found = await deps.db.transaction(async (tx): Promise<ArtifactRelease | Denied> => {
    const license = await activeInstance(tx, signed);
    const reader = await readerOf(deps, tx, gate, license);
    const listed = await publishedReleases(tx, scopeOf(signed), {
      ...query,
      channel: query.channel ?? DEFAULT_CHANNEL,
    });
    const { releases, firstDenied } = allowedReleases(listed, reader, variantOf(gate, license), query.platform);
    const [latest] = releases;
    if (latest) {
      return latest;
    }
    if (firstDenied === null) {
      throw new AppError("not_found", NO_RELEASE);
    }
    return { denied: firstDenied };
  });
  if (isDenied(found)) {
    throw await notLicensed(deps, origin, scopeOf(signed), found.denied);
  }
  return found;
}

async function deliverable(tx: Tx, scope: TenantScope, fileId: string) {
  const [found] = await tx
    .select({ file: artifactFiles, artifact: artifacts })
    .from(artifactFiles)
    .innerJoin(
      artifacts,
      and(eq(artifacts.vendorId, artifactFiles.vendorId), eq(artifacts.id, artifactFiles.artifactId)),
    )
    .where(
      and(
        eq(artifactFiles.vendorId, scope.vendorId),
        eq(artifactFiles.productId, scope.productId),
        eq(artifactFiles.mode, scope.mode),
        eq(artifactFiles.id, fileId),
      ),
    );
  if (!found || found.artifact.status === "draft" || found.file.uploadedAt === null) {
    throw new AppError("not_found", NO_FILE);
  }
  if (found.artifact.status === "yanked" || found.file.purgedAt !== null) {
    throw new AppError("artifact_yanked", defineMessage("this release was withdrawn"));
  }
  return found;
}

async function deliveryStorage(deps: Deps, tx: Tx, file: ArtifactFileRow): Promise<ResolvedStorage> {
  if (file.storage === "local") {
    return LOCAL_STORAGE;
  }
  const storage = await resolveStorage(deps, tx, file.vendorId);
  if (storage.kind !== "s3" || storage.verifiedAt === null) {
    throw new AppError(
      "artifact_storage_unavailable",
      defineMessage("the file storage must be verified again before this file can be downloaded"),
    );
  }
  return storage;
}

interface DownloadRecord {
  file: ArtifactFileRow;
  via: ArtifactDownloadVia;
  actor: Actor;
  ip: string;
  licenseId?: string | null;
  resellerId: string | null;
  activationId?: string | null;
  storeCustomerId?: string | null;
}

async function recordDownload(deps: Deps, tx: Tx, input: DownloadRecord) {
  const { file } = input;
  const storage = await deliveryStorage(deps, tx, file);
  const now = deps.now();
  const id = newId("adl_", now);
  await tx.insert(artifactDownloads).values({
    id,
    vendorId: file.vendorId,
    productId: file.productId,
    mode: file.mode,
    artifactFileId: file.id,
    licenseId: input.licenseId ?? null,
    activationId: input.activationId ?? null,
    storeCustomerId: input.storeCustomerId ?? null,
    via: input.via,
    ipTruncated: await storedIp(tx, file.vendorId, input.ip),
    createdAt: now,
  });
  await recordEvent(tx, input.actor, {
    action: "artifact.downloaded",
    vendorId: file.vendorId,
    productId: file.productId,
    mode: file.mode,
    licenseId: input.licenseId ?? null,
    resellerId: input.resellerId,
    at: now,
    data: { downloadId: id, artifactId: file.artifactId, fileId: file.id, via: input.via },
  });
  const ttlSeconds = await vendorSetting(tx, file.vendorId, "artifacts.urlTtlSeconds");
  return presignRead(deps, storage, file, { ttlSeconds, downloadId: id });
}

async function licensedFile(
  deps: Deps,
  tx: Tx,
  gate: CapabilityGate,
  license: LicenseRow,
  fileId: string,
): Promise<ArtifactFileRow | Denied> {
  const { file, artifact } = await deliverable(tx, scopeOf(license), fileId);
  const files = (await filesByRelease(tx, scopeOf(license), [artifact.id])).get(artifact.id) ?? [];
  if (!variantFiles(files, variantOf(gate, license)).some((candidate) => candidate.id === fileId)) {
    throw new AppError("not_found", NO_FILE);
  }
  if (!artifact.access.public) {
    gate.assertEnabled(CAPABILITY);
  }
  const decision = evaluateAccess(artifact.access, await factsOf(deps, tx, license), artifact, deps.now());
  if (!decision.allowed) {
    return { denied: decision.missing };
  }
  const max = await vendorSetting(tx, license.vendorId, "artifacts.downloadsPerLicensePerHour");
  await enforceRateLimit(tx, `artifacts:license:${license.id}`, { max, seconds: HOUR_SECONDS }, deps.now());
  return file;
}

export async function instanceDownload(
  deps: Deps,
  signed: SignedInstance,
  input: { fileId: string; ip: string; origin: RequestOrigin },
) {
  const gate = await artifactGate(deps, signed.vendorId);
  const given = await deps.db.transaction(async (tx) => {
    const license = await activeInstance(tx, signed);
    const file = await licensedFile(deps, tx, gate, license, input.fileId);
    if (isDenied(file)) {
      return file;
    }
    return recordDownload(deps, tx, {
      file,
      via: "instance",
      actor: { type: "instance", id: signed.instanceJkt },
      ip: input.ip,
      licenseId: license.id,
      resellerId: license.resellerId,
      activationId: signed.activationId,
    });
  });
  if (isDenied(given)) {
    throw await notLicensed(deps, input.origin, scopeOf(signed), given.denied);
  }
  return given;
}

async function publicScope(deps: BaseDeps, hostname: string, slug: string, mode: LiveOrTest | undefined) {
  const site = await servedSite(deps, hostname);
  if (!site) {
    throw new AppError("not_found", NO_RELEASE);
  }
  const scoped = await withVendor(deps, site.vendorId);
  const [product] = await scoped.db
    .select({ id: products.id, archivedAt: products.archivedAt })
    .from(products)
    .where(
      and(
        eq(products.vendorId, site.vendorId),
        eq(products.slug, slug),
        site.productId === null ? undefined : eq(products.id, site.productId),
      ),
    );
  if (!product || product.archivedAt !== null) {
    throw new AppError("not_found", NO_RELEASE);
  }
  return { scoped, scope: { vendorId: site.vendorId, productId: product.id, mode: siteMode(site, mode) } };
}

async function limitPublic(deps: BaseDeps, kind: string, ip: string) {
  const window = await perMinute(deps.db, "artifacts.publicPerIpPerMinute");
  await enforceRateLimit(deps.db, `artifacts:public:${kind}:${rateLimitAddress(ip)}`, window, deps.now());
}

export interface PublicTarget {
  hostname: string;
  slug: string;
  mode: LiveOrTest | undefined;
  ip: string;
}

export async function publicManifest(
  deps: Deps,
  target: PublicTarget,
  query: { artifact: string; channel?: string | undefined; platform?: string | undefined },
) {
  await limitPublic(deps, "manifest", target.ip);
  const { scoped, scope } = await publicScope(deps, target.hostname, target.slug, target.mode);
  return scoped.db.transaction(async (tx) => {
    const listed = await publishedReleases(tx, scope, {
      slug: query.artifact,
      channel: query.channel ?? DEFAULT_CHANNEL,
    });
    const now = deps.now();
    const reader: Reader = (row, publishedAt) => evaluateAccess(row.access, null, { publishedAt }, now);
    const [latest] = allowedReleases(listed, reader, null, query.platform).releases;
    if (!latest) {
      throw new AppError("not_found", NO_RELEASE);
    }
    return latest;
  });
}

export async function publicDownload(deps: Deps, target: PublicTarget, fileId: string) {
  await limitPublic(deps, "download", target.ip);
  const { scoped, scope } = await publicScope(deps, target.hostname, target.slug, target.mode);
  return scoped.db.transaction(async (tx) => {
    const { file, artifact } = await deliverable(tx, scope, fileId);
    if (!artifact.access.public || file.resellerId !== null) {
      throw new AppError("not_found", NO_FILE);
    }
    return recordDownload(deps, tx, {
      file,
      via: "public",
      actor: { type: "system" },
      ip: target.ip,
      resellerId: null,
    });
  });
}

function assertDownloadsOn(row: { portalDownloadsEnabled: boolean }) {
  if (!row.portalDownloadsEnabled) {
    throw new AppError("portal_disabled", defineMessage("downloads are turned off for this product"));
  }
}

async function portalLicense(deps: Deps, request: PortalRequest, licenseId: string) {
  const portal = await portalBuyer(deps, request);
  const row = await portalLicenseRow(deps, portal, licenseId);
  assertPortalEnabled(row);
  assertDownloadsOn(row);
  return { portal, license: row.license, scoped: await withVendor(deps, row.license.vendorId) };
}

export async function portalDownloads(deps: Deps, request: PortalRequest, licenseId: string) {
  const { license, scoped } = await portalLicense(deps, request, licenseId);
  const gate = await artifactGate(scoped, license.vendorId);
  return scoped.db.transaction(async (tx) => {
    const reader = await readerOf(scoped, tx, gate, license);
    const variant = variantOf(gate, license);
    const listed = await publishedReleases(tx, scopeOf(license), {});
    const data = listed.flatMap(({ row, files }) => {
      const chosen = variantFiles(files, variant);
      if (chosen.length === 0 || !reader(row, row.publishedAt).allowed) {
        return [];
      }
      return [
        {
          id: row.id,
          name: row.name,
          slug: row.slug,
          channel: row.channel,
          version: row.version,
          notesMd: row.notesMd,
          publishedAt: row.publishedAt?.toISOString() ?? null,
          files: chosen.map((file) => ({
            id: file.id,
            platform: file.platform,
            filename: file.filename,
            size: file.size,
            sha256: file.sha256,
          })),
        },
      ];
    });
    return { data };
  });
}

export async function portalDownload(
  deps: Deps,
  request: PortalRequest,
  input: { fileId: string; licenseId: string; ip: string; origin: RequestOrigin },
) {
  const { portal, license, scoped } = await portalLicense(deps, request, input.licenseId);
  const gate = await artifactGate(scoped, license.vendorId);
  const given = await scoped.db.transaction(async (tx) => {
    const file = await licensedFile(scoped, tx, gate, license, input.fileId);
    if (isDenied(file)) {
      return file;
    }
    return recordDownload(scoped, tx, {
      file,
      via: "portal",
      actor: { type: "store_customer", id: portal.buyer.id },
      ip: input.ip,
      licenseId: license.id,
      resellerId: license.resellerId,
      storeCustomerId: portal.buyer.id,
    });
  });
  if (isDenied(given)) {
    throw await notLicensed(scoped, input.origin, scopeOf(license), given.denied);
  }
  return given;
}

async function visibleLicense(tx: Tx, principal: Principal, productId: string, licenseId: string) {
  const [license] = await tx
    .select({ resellerId: licenses.resellerId })
    .from(licenses)
    .where(and(visibleLicenses(principal, "read"), eq(licenses.productId, productId), eq(licenses.id, licenseId)));
  if (!license) {
    throw termsMissing();
  }
  return license;
}

export async function vendorDownload(
  deps: Deps,
  principal: Principal,
  input: { fileId: string; licenseId?: string | undefined; ip: string },
) {
  assertVendorCredential(principal);
  const gate = await artifactGate(deps, principal.vendorId);
  return deps.db.transaction(async (tx) => {
    const [row] = await tx
      .select({ productId: artifactFiles.productId })
      .from(artifactFiles)
      .where(
        and(
          eq(artifactFiles.vendorId, principal.vendorId),
          eq(artifactFiles.mode, principal.mode),
          eq(artifactFiles.id, input.fileId),
        ),
      );
    if (!row || (principal.productIds && !principal.productIds.includes(row.productId))) {
      throw new AppError("not_found", NO_FILE);
    }
    const scope = scopeOf({ vendorId: principal.vendorId, productId: row.productId, mode: principal.mode });
    const { file, artifact } = await deliverable(tx, scope, input.fileId);
    if (!artifact.access.public) {
      gate.assertEnabled(CAPABILITY);
    }
    const license =
      input.licenseId === undefined ? null : await visibleLicense(tx, principal, row.productId, input.licenseId);
    return recordDownload(deps, tx, {
      file,
      via: "api",
      actor: actorOf(principal),
      ip: input.ip,
      licenseId: input.licenseId ?? null,
      resellerId: license?.resellerId ?? null,
    });
  });
}

export async function openLocalFile(
  deps: Deps,
  input: { fileId: string; v: string; dl: string; exp: string; sig: string },
) {
  const isValid = verifyLocalUrl(
    deps.config.MARQUEKEY_KEK,
    { fileId: input.fileId, vendorId: input.v, downloadId: input.dl, exp: input.exp, sig: input.sig },
    deps.now(),
  );
  if (!isValid) {
    throw new AppError("invalid_signature", defineMessage("the download link is not valid or it expired"));
  }
  const scoped = await withVendor(deps, input.v);
  const [found] = await scoped.db
    .select({ file: artifactFiles, status: artifacts.status })
    .from(artifactFiles)
    .innerJoin(
      artifacts,
      and(eq(artifacts.vendorId, artifactFiles.vendorId), eq(artifacts.id, artifactFiles.artifactId)),
    )
    .where(and(eq(artifactFiles.vendorId, input.v), eq(artifactFiles.id, input.fileId)));
  if (found?.file.storage !== "local") {
    throw new AppError("not_found", NO_FILE);
  }
  if (found.status === "yanked" || found.file.purgedAt !== null) {
    throw new AppError("artifact_yanked", defineMessage("this release was withdrawn"));
  }
  const info = await statLocal(deps, input.v, found.file.storageKey);
  if (!info) {
    throw new AppError("not_found", NO_FILE);
  }
  return { file: found.file, size: info.size, stream: openLocal(deps, input.v, found.file.storageKey) };
}
