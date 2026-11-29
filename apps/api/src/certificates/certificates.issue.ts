import { X509Certificate } from "node:crypto";
import { brandDomains } from "@marquekey/db/brands";
import { acmeIssuances, type CertificateKind, domainCertificates } from "@marquekey/db/cloud-domains";
import { productHosts } from "@marquekey/db/product-hosts";
import { users } from "@marquekey/db/users";
import { newId } from "@marquekey/platform/ids";
import { addMinutes, SECONDS } from "@marquekey/platform/time";
import { and, asc, count, eq, gt, inArray, isNotNull, isNull, lte, min, ne, notInArray, or, sql } from "drizzle-orm";
import { getDomain } from "tldts";
import { z } from "zod";
import { recordEvent } from "../audit/audit.service.ts";
import type { Deps, Tx } from "../infra/context.ts";
import { vendorHostDomain } from "../infra/host-routing.ts";
import { instanceSetting, readSettings } from "../infra/settings.ts";
import { readInstanceSecret } from "../instance-secrets/instance-secrets.service.ts";
import { emitNotice } from "../notifications/notifications.service.ts";
import {
  type AcmeAccount,
  AcmeProblem,
  acmeDirectory,
  type Dns01Publisher,
  type ExternalAccountBinding,
  orderCertificate,
  registerAccount,
  renewalWindowStart,
} from "./certificates.acme.ts";
import { cloudflareDns01 } from "./certificates.dns01.ts";
import {
  acmeAccountKeys,
  CLOUDFLARE_TOKEN_SECRET,
  certificateKeyAad,
  certificateScope,
  FALLBACK_EAB_SECRET,
  isCloud,
} from "./certificates.service.ts";

const PRIMARY_GUARD = { limit: 40, windowMs: 7 * SECONDS.day * 1000 };
const FALLBACK_GUARD = { limit: 100, windowMs: SECONDS.hour * 1000 };
const DUPLICATE_GUARD = { limit: 5, windowMs: 7 * SECONDS.day * 1000 };
const GUARD_RETENTION_MS = Math.max(PRIMARY_GUARD.windowMs, FALLBACK_GUARD.windowMs, DUPLICATE_GUARD.windowMs);
const BACKOFF_KEYS = ["tls.issue.maxAttempts", "tls.issue.backoffBaseMinutes", "tls.issue.maxBackoffHours"] as const;
const WEB_PURPOSES = ["store", "portal"] as const;

const FallbackEabSchema = z.object({ keyId: z.string().min(1), hmacKey: z.string().min(1) });

type CertificateRow = typeof domainCertificates.$inferSelect;
type Sleep = (ms: number) => Promise<void>;

const wait: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

interface Directories {
  primary: string;
  fallback: string | null;
}

interface WantedCertificate {
  vendorId: string | null;
  host: string;
  kind: CertificateKind;
}

async function wantedCertificates(deps: Deps): Promise<WantedCertificate[]> {
  const now = deps.now();
  const srcHosts = await deps.db
    .select({ vendorId: productHosts.vendorId, host: productHosts.host })
    .from(productHosts)
    .where(
      and(
        ne(productHosts.source, "external"),
        or(isNotNull(productHosts.verifiedAt), gt(productHosts.aliasUntil, now)),
      ),
    );
  const sites = await deps.db
    .select({ vendorId: brandDomains.vendorId, host: brandDomains.host, purpose: brandDomains.purpose })
    .from(brandDomains)
    .where(
      and(
        inArray(brandDomains.purpose, WEB_PURPOSES),
        or(
          eq(brandDomains.status, "verified"),
          and(eq(brandDomains.status, "failing"), gt(brandDomains.graceUntil, now)),
        ),
      ),
    );
  const domain = await vendorHostDomain(deps.db);
  return [
    ...srcHosts.map((row) => ({ vendorId: row.vendorId, host: row.host, kind: "src" as const })),
    ...sites.map((row) => ({ vendorId: row.vendorId, host: row.host, kind: row.purpose as "store" | "portal" })),
    ...(domain === null ? [] : [{ vendorId: null, host: `*.${domain}`, kind: "platform_wildcard" as const }]),
  ];
}

async function reconcileCertificates(deps: Deps): Promise<{ added: number; removed: number }> {
  const wanted = await wantedCertificates(deps);
  const keyOf = (row: { vendorId: string | null; host: string }) => `${row.vendorId ?? ""}|${row.host}`;
  const wantedKeys = new Set(wanted.map(keyOf));
  const existing = await deps.db
    .select({ id: domainCertificates.id, vendorId: domainCertificates.vendorId, host: domainCertificates.host })
    .from(domainCertificates);
  const stale = existing.filter((row) => !wantedKeys.has(keyOf(row))).map((row) => row.id);
  const existingKeys = new Set(existing.map(keyOf));
  const missing = wanted.filter((row) => !existingKeys.has(keyOf(row)));
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    if (stale.length > 0) {
      await tx.delete(domainCertificates).where(inArray(domainCertificates.id, stale));
    }
    if (missing.length > 0) {
      await tx
        .insert(domainCertificates)
        .values(missing.map((row) => ({ id: newId("crt_", now), ...row, status: "pending" as const, createdAt: now })))
        .onConflictDoNothing();
    }
  });
  return { added: missing.length, removed: stale.length };
}

function registeredDomainOf(host: string): string {
  const bare = host.replace(/^\*\./, "");
  return getDomain(bare, { allowPrivateDomains: true }) ?? bare;
}

async function reserveIssuance(tx: Tx, now: Date, host: string, directoryUrl: string, isPrimary: boolean) {
  const registeredDomain = registeredDomainOf(host);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`acme_issuances:${registeredDomain}`}, 0))`);
  const guard = isPrimary ? PRIMARY_GUARD : FALLBACK_GUARD;
  const windowOf = async (where: ReturnType<typeof and>, windowMs: number) => {
    const [row] = await tx
      .select({ issued: count(), oldest: min(acmeIssuances.at) })
      .from(acmeIssuances)
      .where(
        and(
          where,
          eq(acmeIssuances.directoryUrl, directoryUrl),
          gt(acmeIssuances.at, new Date(now.getTime() - windowMs)),
        ),
      );
    return row ?? { issued: 0, oldest: null };
  };
  const domainWindow = await windowOf(eq(acmeIssuances.registeredDomain, registeredDomain), guard.windowMs);
  if (domainWindow.oldest && domainWindow.issued >= guard.limit) {
    return new Date(domainWindow.oldest.getTime() + guard.windowMs);
  }
  const hostWindow = await windowOf(eq(acmeIssuances.host, host), DUPLICATE_GUARD.windowMs);
  if (hostWindow.oldest && hostWindow.issued >= DUPLICATE_GUARD.limit) {
    return new Date(hostWindow.oldest.getTime() + DUPLICATE_GUARD.windowMs);
  }
  await tx.insert(acmeIssuances).values({ registeredDomain, host, directoryUrl, at: now });
  return null;
}

async function releaseIssuance(deps: Deps, host: string, directoryUrl: string, at: Date) {
  await deps.db
    .delete(acmeIssuances)
    .where(
      and(
        eq(acmeIssuances.registeredDomain, registeredDomainOf(host)),
        eq(acmeIssuances.host, host),
        eq(acmeIssuances.directoryUrl, directoryUrl),
        eq(acmeIssuances.at, at),
      ),
    );
}

type Admission =
  | { kind: "skipped" }
  | { kind: "admitted"; certificate: CertificateRow; directoryUrl: string; reservedAt: Date };

async function admit(deps: Deps, certificateId: string, directories: Directories): Promise<Admission> {
  return deps.db.transaction(async (tx) => {
    const now = deps.now();
    const [certificate] = await tx
      .select()
      .from(domainCertificates)
      .where(eq(domainCertificates.id, certificateId))
      .for("update", { skipLocked: true });
    if (!certificate || (certificate.retryAfter !== null && certificate.retryAfter > now)) {
      return { kind: "skipped" };
    }
    await tx
      .update(domainCertificates)
      .set({ retryAfter: addMinutes(now, await instanceSetting(tx, "tls.issue.leaseMinutes")) })
      .where(eq(domainCertificates.id, certificate.id));
    const candidates = [directories.primary, ...(directories.fallback ? [directories.fallback] : [])];
    const blockedUntil: Date[] = [];
    for (const directoryUrl of candidates) {
      const until = await reserveIssuance(
        tx,
        now,
        certificate.host,
        directoryUrl,
        directoryUrl === directories.primary,
      );
      if (!until) {
        return { kind: "admitted", certificate, directoryUrl, reservedAt: now };
      }
      blockedUntil.push(until);
    }
    await tx
      .update(domainCertificates)
      .set({
        retryAfter: new Date(Math.min(...blockedUntil.map((until) => until.getTime()))),
        lastError: "rate_limit_guard",
      })
      .where(eq(domainCertificates.id, certificate.id));
    return { kind: "skipped" };
  });
}

async function accountFor(deps: Deps & { sleep: Sleep }, directoryUrl: string, directories: Directories) {
  const directory = await acmeDirectory(deps, directoryUrl);
  const account: AcmeAccount = { directory, keys: await acmeAccountKeys(deps), url: null, nonce: null };
  const stored =
    directoryUrl === directories.fallback ? await readInstanceSecret(deps.db, deps, FALLBACK_EAB_SECRET) : null;
  const eab: ExternalAccountBinding | null = stored ? FallbackEabSchema.parse(JSON.parse(stored)) : null;
  const [operator] = await deps.db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.isInstanceOperator, true))
    .orderBy(asc(users.createdAt))
    .limit(1);
  await registerAccount(deps, account, operator?.email ?? null, eab);
  return account;
}

async function dns01Of(deps: Deps, sleep: Sleep): Promise<Dns01Publisher> {
  const token = await readInstanceSecret(deps.db, deps, CLOUDFLARE_TOKEN_SECRET);
  const settings = await readSettings(deps.db, ["tls.cloudflareZoneId"]);
  const zoneId = settings["tls.cloudflareZoneId"];
  if (!token || !zoneId) {
    throw new Error("the wildcard certificate needs the Cloudflare token and zone of the vendor host domain");
  }
  return cloudflareDns01(deps, sleep, { token, zoneId });
}

async function resellerOfCertificate(tx: Tx, certificate: { vendorId: string; host: string; kind: CertificateKind }) {
  const [row] =
    certificate.kind === "src"
      ? await tx
          .select({ resellerId: productHosts.resellerId })
          .from(productHosts)
          .where(and(eq(productHosts.vendorId, certificate.vendorId), eq(productHosts.host, certificate.host)))
          .limit(1)
      : await tx
          .select({ resellerId: brandDomains.resellerId })
          .from(brandDomains)
          .where(and(eq(brandDomains.vendorId, certificate.vendorId), eq(brandDomains.host, certificate.host)))
          .limit(1);
  return row?.resellerId ?? null;
}

async function recordFailure(deps: Deps, certificate: CertificateRow, error: unknown) {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 1024);
  const rateLimitSeconds =
    error instanceof AcmeProblem && error.type === "rateLimited" ? error.retryAfterSeconds : null;
  await deps.db.transaction(async (tx) => {
    const now = deps.now();
    const [current] = await tx
      .select()
      .from(domainCertificates)
      .where(eq(domainCertificates.id, certificate.id))
      .for("update");
    if (!current) {
      return;
    }
    const policy = await readSettings(tx, BACKOFF_KEYS);
    const attempts = current.attempts + 1;
    const backoffMs = Math.min(
      policy["tls.issue.backoffBaseMinutes"] * SECONDS.minute * 1000 * 2 ** (attempts - 1),
      policy["tls.issue.maxBackoffHours"] * SECONDS.hour * 1000,
    );
    const retryAfter = new Date(now.getTime() + (rateLimitSeconds === null ? backoffMs : rateLimitSeconds * 1000));
    const isFailed = current.status !== "active" && attempts >= policy["tls.issue.maxAttempts"];
    await tx
      .update(domainCertificates)
      .set({ attempts, lastError: message, retryAfter, status: isFailed ? "failed" : current.status })
      .where(eq(domainCertificates.id, current.id));
    if (current.vendorId === null || current.kind === "platform_wildcard" || attempts !== 1) {
      return;
    }
    const data = { certificateId: current.id, host: current.host, kind: current.kind };
    const resellerId = await resellerOfCertificate(tx, { ...current, vendorId: current.vendorId });
    await recordEvent(
      tx,
      { type: "system" },
      {
        action: "domain.certificate_failed",
        vendorId: current.vendorId,
        resellerId,
        at: now,
        data: { ...data, attempts, error: message },
      },
    );
    await emitNotice(tx, {
      type: "domain.certificate_failed",
      vendorId: current.vendorId,
      resellerId,
      subject: { type: "domain_certificate", ref: current.id, name: current.host },
      data: { certificateId: current.id, host: current.host, error: message },
      dedupeKey: `domain.certificate_failed:${current.id}:${now.toISOString()}`,
      at: now,
    });
  });
}

async function storeIssued(
  deps: Deps & { sleep: Sleep },
  certificate: CertificateRow,
  ordered: Awaited<ReturnType<typeof orderCertificate>>,
  account: AcmeAccount,
  directoryUrl: string,
) {
  const leaf = new X509Certificate(ordered.leafPem);
  const notBefore = new Date(leaf.validFrom);
  const notAfter = new Date(leaf.validTo);
  const halfLife = new Date(notBefore.getTime() + (notAfter.getTime() - notBefore.getTime()) / 2);
  const windowStart = await renewalWindowStart(deps, account.directory, ordered.leafPem).catch(() => null);
  const renewAfter = windowStart && windowStart < halfLife ? windowStart : halfLife;
  await deps.db.transaction(async (tx) => {
    const [current] = await tx
      .select({ id: domainCertificates.id })
      .from(domainCertificates)
      .where(eq(domainCertificates.id, certificate.id))
      .for("update");
    if (!current) {
      return;
    }
    const keyEnc = await deps.secrets.seal(
      tx,
      certificateScope(certificate),
      ordered.keyPem,
      certificateKeyAad(certificate),
    );
    await tx
      .update(domainCertificates)
      .set({
        status: "active",
        certPem: ordered.chainPem,
        keyEnc,
        issuerCa: directoryUrl,
        notAfter,
        renewAfter,
        attempts: 0,
        lastError: null,
        retryAfter: null,
      })
      .where(eq(domainCertificates.id, certificate.id));
    if (certificate.vendorId === null || certificate.kind === "platform_wildcard") {
      return;
    }
    await recordEvent(
      tx,
      { type: "system" },
      {
        action: "domain.certificate_issued",
        vendorId: certificate.vendorId,
        at: deps.now(),
        data: {
          certificateId: certificate.id,
          host: certificate.host,
          kind: certificate.kind,
          notAfter: notAfter.toISOString(),
          isRenewal: certificate.status === "active",
        },
      },
    );
  });
}

interface IssueOptions {
  sleep?: Sleep;
  dns01?: Dns01Publisher;
}

type IssueDeps = Deps & { sleep: Sleep; dns01: Dns01Publisher | null };

async function issueOne(deps: IssueDeps, certificateId: string, directories: Directories) {
  const admission = await admit(deps, certificateId, directories);
  if (admission.kind !== "admitted") {
    return false;
  }
  const { certificate, reservedAt } = admission;
  let directoryUrl = admission.directoryUrl;
  try {
    const isWildcard = certificate.kind === "platform_wildcard";
    const dns = isWildcard ? (deps.dns01 ?? (await dns01Of(deps, deps.sleep))) : null;
    const replacing =
      certificate.status === "active" && certificate.issuerCa === directoryUrl ? certificate.certPem : null;
    let account = await accountFor(deps, directoryUrl, directories);
    let ordered: Awaited<ReturnType<typeof orderCertificate>>;
    try {
      ordered = await orderCertificate(deps, account, certificate.host, { dns, replacing });
    } catch (error) {
      const canFallBack =
        error instanceof AcmeProblem &&
        error.type === "rateLimited" &&
        directories.fallback !== null &&
        directoryUrl !== directories.fallback;
      if (!canFallBack || !directories.fallback) {
        throw error;
      }
      const fallback = directories.fallback;
      await releaseIssuance(deps, certificate.host, directoryUrl, reservedAt);
      const blocked = await deps.db.transaction((tx) =>
        reserveIssuance(tx, reservedAt, certificate.host, fallback, false),
      );
      if (blocked) {
        throw error;
      }
      deps.log("certificates.issue.fallback", { certificateId, from: directoryUrl, to: fallback });
      directoryUrl = fallback;
      account = await accountFor(deps, directoryUrl, directories);
      ordered = await orderCertificate(deps, account, certificate.host, { dns, replacing: null });
    }
    await storeIssued(deps, certificate, ordered, account, directoryUrl);
    return true;
  } catch (error) {
    deps.log("certificates.issue.failed", {
      certificateId,
      error: error instanceof Error ? error.message : String(error),
    });
    if (certificate.status !== "active") {
      await releaseIssuance(deps, certificate.host, directoryUrl, reservedAt);
    }
    await recordFailure(deps, certificate, error);
    return false;
  }
}

export async function issueDueCertificates(deps: Deps, options: IssueOptions = {}) {
  if (!(await isCloud(deps.db))) {
    return { added: 0, removed: 0, issued: 0, failed: 0 };
  }
  const reconciled = await reconcileCertificates(deps);
  const now = deps.now();
  const settings = await readSettings(deps.db, [
    "tls.issueBatchSize",
    "tls.acme.directoryUrl",
    "tls.acme.fallbackDirectoryUrl",
  ]);
  const directories = {
    primary: settings["tls.acme.directoryUrl"],
    fallback: settings["tls.acme.fallbackDirectoryUrl"],
  };
  await deps.db.delete(acmeIssuances).where(lte(acmeIssuances.at, new Date(now.getTime() - GUARD_RETENTION_MS)));
  const isDue = or(isNull(domainCertificates.retryAfter), lte(domainCertificates.retryAfter, now));
  const due = await deps.db
    .select({ id: domainCertificates.id })
    .from(domainCertificates)
    .where(
      and(
        isDue,
        or(
          notInArray(domainCertificates.status, ["active", "revoked"]),
          and(eq(domainCertificates.status, "active"), lte(domainCertificates.renewAfter, now)),
        ),
      ),
    )
    .orderBy(sql`${domainCertificates.retryAfter} asc nulls first`, asc(domainCertificates.id))
    .limit(settings["tls.issueBatchSize"]);
  let issued = 0;
  for (const { id } of due) {
    const issueDeps = { ...deps, sleep: options.sleep ?? wait, dns01: options.dns01 ?? null };
    issued += (await issueOne(issueDeps, id, directories)) ? 1 : 0;
  }
  return { ...reconciled, issued, failed: due.length - issued };
}
