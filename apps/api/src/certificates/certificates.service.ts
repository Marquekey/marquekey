import type { Db } from "@marquekey/db";
import { domainCertificates } from "@marquekey/db/cloud-domains";
import { vendorSuspensions } from "@marquekey/db/cloud-vendors";
import { productHosts } from "@marquekey/db/product-hosts";
import { vendors } from "@marquekey/db/vendors";
import { and, eq, gt, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { cidrIsWithin } from "../infra/cidr.ts";
import type { BaseDeps, Deps, Tx } from "../infra/context.ts";
import type { SecretScope } from "../infra/crypto.ts";
import { normalizeHostname } from "../infra/dns.ts";
import { timingSafeEqual } from "../infra/encoding.ts";
import { notFound } from "../infra/errors.ts";
import { servingBrandDomain, vendorHostDomain } from "../infra/host-routing.ts";
import { instanceSetting } from "../infra/settings.ts";
import { readInstanceSecret, writeInstanceSecret } from "../instance-secrets/instance-secrets.service.ts";
import { TLS_ASK_SECRET } from "../internal/internal.service.ts";
import { exportAccountKey, generateKeyPair, importAccountKey, keyAuthorization } from "./certificates.acme.ts";

const ACME_ACCOUNT_SECRET = "tls.acmeAccountKey";
export const CLOUDFLARE_TOKEN_SECRET = "tls.cloudflareToken";
export const FALLBACK_EAB_SECRET = "tls.acmeFallbackEab";

const MAX_DOMAIN_LENGTH = 253;
const ACME_TOKEN = /^[A-Za-z0-9_-]{16,128}$/;
const VENDOR_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

type Executor = Db | Tx;
type CertificateRow = typeof domainCertificates.$inferSelect;

export function certificateScope(row: Pick<CertificateRow, "vendorId">): SecretScope {
  return row.vendorId === null ? "instance" : { vendorId: row.vendorId };
}

export function certificateKeyAad(row: Pick<CertificateRow, "id">): string {
  return `domain_certificates.key_enc:${row.id}`;
}

export async function isCloud(db: Executor): Promise<boolean> {
  return (await instanceSetting(db, "instance.profile")) === "cloud";
}

export async function acmeAccountKeys(deps: Pick<Deps, "db" | "secrets" | "now">): Promise<CryptoKeyPair> {
  const stored = await readInstanceSecret(deps.db, deps, ACME_ACCOUNT_SECRET);
  if (stored) {
    return importAccountKey(stored);
  }
  const keys = await generateKeyPair();
  const serialized = await exportAccountKey(keys);
  await deps.db.transaction((tx) => writeInstanceSecret(tx, deps, ACME_ACCOUNT_SECRET, serialized, deps.now()));
  return keys;
}

export async function answerAcmeChallenge(deps: Deps, token: string): Promise<string> {
  if (!ACME_TOKEN.test(token) || !(await isCloud(deps.db))) {
    throw notFound("route");
  }
  const stored = await readInstanceSecret(deps.db, deps, ACME_ACCOUNT_SECRET);
  if (!stored) {
    throw notFound("route");
  }
  return keyAuthorization(await importAccountKey(stored), token);
}

interface EdgeHost {
  vendorId: string | null;
  certificateHost: string;
}

async function vendorHostOf(db: Executor, host: string, now: Date): Promise<EdgeHost | null | undefined> {
  const domain = await vendorHostDomain(db);
  if (domain === null || !host.endsWith(`.${domain}`)) {
    return undefined;
  }
  const label = host.slice(0, -domain.length - 1);
  if (!VENDOR_LABEL.test(label)) {
    return null;
  }
  const [vendor] = await db
    .select({ status: vendors.status, reservedUntil: vendors.reservedUntil })
    .from(vendors)
    .where(or(eq(vendors.slug, label), and(eq(vendors.previousSlug, label), gt(vendors.slugAliasUntil, now))))
    .orderBy(sql`${vendors.slug} = ${label} desc`)
    .limit(1);
  const isReserved = vendor?.status === "deleted" && vendor.reservedUntil !== null && vendor.reservedUntil > now;
  return vendor && (vendor.status !== "deleted" || isReserved)
    ? { vendorId: null, certificateHost: `*.${domain}` }
    : null;
}

async function vendorState(db: Executor, vendorId: string) {
  const [row] = await db
    .select({ status: vendors.status, blocksInstances: vendorSuspensions.blockInstances })
    .from(vendors)
    .leftJoin(vendorSuspensions, eq(vendorSuspensions.vendorId, vendors.id))
    .where(eq(vendors.id, vendorId));
  return row ?? null;
}

async function edgeHostOf(db: Executor, host: string, now: Date): Promise<EdgeHost | null> {
  const vendorHost = await vendorHostOf(db, host, now);
  if (vendorHost !== undefined) {
    return vendorHost;
  }
  const [src] = await db
    .select({ vendorId: productHosts.vendorId })
    .from(productHosts)
    .where(
      and(
        eq(productHosts.host, host),
        ne(productHosts.source, "external"),
        or(isNotNull(productHosts.verifiedAt), gt(productHosts.aliasUntil, now)),
      ),
    );
  if (src) {
    const state = await vendorState(db, src.vendorId);
    return state && state.status !== "deleted" ? { vendorId: src.vendorId, certificateHost: host } : null;
  }
  const site = await servingBrandDomain(db, host, now);
  if (!site) {
    return null;
  }
  const state = await vendorState(db, site.vendorId);
  const isClosed =
    !state || state.status === "deleting" || state.status === "deleted" || state.blocksInstances === true;
  return isClosed ? null : { vendorId: site.vendorId, certificateHost: host };
}

async function servedCertificate(db: Executor, domain: string, now: Date): Promise<CertificateRow | null> {
  if (domain.length === 0 || domain.length > MAX_DOMAIN_LENGTH) {
    return null;
  }
  const edgeHost = await edgeHostOf(db, normalizeHostname(domain), now);
  if (!edgeHost) {
    return null;
  }
  const [row] = await db
    .select()
    .from(domainCertificates)
    .where(
      and(
        eq(domainCertificates.host, edgeHost.certificateHost),
        edgeHost.vendorId === null
          ? isNull(domainCertificates.vendorId)
          : eq(domainCertificates.vendorId, edgeHost.vendorId),
        eq(domainCertificates.status, "active"),
        gt(domainCertificates.notAfter, now),
      ),
    );
  return row ?? null;
}

async function assertEdgeCaller(deps: Deps, ip: string, presented: string | undefined) {
  if (presented === undefined || !(await isCloud(deps.db))) {
    throw notFound("route");
  }
  const secret = await readInstanceSecret(deps.db, deps, TLS_ASK_SECRET);
  const allowed = await instanceSetting(deps.db, "cloud.edge.allowedCidrs");
  if (!secret || !timingSafeEqual(presented, secret) || !allowed.some((cidr) => cidrIsWithin(ip, cidr))) {
    throw notFound("route");
  }
}

export async function askEdge(deps: Deps, ip: string, presented: string | undefined, domain: string) {
  await assertEdgeCaller(deps, ip, presented);
  if (!(await servedCertificate(deps.db, domain, deps.now()))) {
    throw notFound("route");
  }
  return { allowed: true as const };
}

export async function edgeCertificate(
  deps: Deps,
  ip: string,
  presented: string | undefined,
  serverName: string,
): Promise<string | null> {
  await assertEdgeCaller(deps, ip, presented);
  const row = await servedCertificate(deps.db, serverName, deps.now());
  if (!row?.certPem || !row.keyEnc) {
    return null;
  }
  const key = await deps.secrets.open(deps.db, certificateScope(row), row.keyEnc, certificateKeyAad(row));
  return `${row.certPem.trim()}\n${key.trim()}\n`;
}

export async function storeTlsSecret(
  deps: Pick<BaseDeps, "db" | "now"> & Pick<Deps, "secrets">,
  name: typeof CLOUDFLARE_TOKEN_SECRET | typeof FALLBACK_EAB_SECRET,
  value: string,
) {
  await deps.db.transaction((tx) => writeInstanceSecret(tx, deps, name, value, deps.now()));
}
