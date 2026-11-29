import { type BrandDomainPurpose, brandDomains, brands } from "@marquekey/db/brands";
import { HOSTNAME_PATTERN } from "@marquekey/db/domains";
import { productHosts } from "@marquekey/db/product-hosts";
import { vendors } from "@marquekey/db/vendors";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { addDays } from "@marquekey/platform/time";
import { and, eq, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { assertCustomDomainAllowed } from "../cloud-plans/cloud-plans.limits.ts";
import { type Actor, actorOf, type BaseDeps, type Deps, type Principal, type Tx } from "../infra/context.ts";
import { type DnsNetwork, dnsLimits, normalizeHostname, verifyDomainTxt } from "../infra/dns.ts";
import { AppError, failureOf, isUniqueViolation } from "../infra/errors.ts";
import { certificatesOfHosts, type HostCertificateView } from "../infra/host-certificates.ts";
import { vendorHostDomain } from "../infra/host-routing.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { enforceRateLimit } from "../infra/rate-limit.ts";
import { resellerMatches } from "../infra/scope.ts";
import { instanceSetting, readSettings } from "../infra/settings.ts";
import { emitNotice } from "../notifications/notifications.service.ts";

type DomainRow = typeof brandDomains.$inferSelect;

const DOMAINS_ORDER: Keyset = { sort: brandDomains.host, id: brandDomains.id, direction: "asc" };
const RECORD_PREFIX = "_marquekey";
const HOSTNAME = new RegExp(HOSTNAME_PATTERN);
const SYSTEM: Actor = { type: "system" };

const domainNotFound = () => new AppError("not_found", defineMessage("domain not found"));
const hostTaken = (host: string) =>
  new AppError("host_taken", defineMessage("{host} is already used"), { host }, { setting: "host" });

function publicHost(deps: Pick<BaseDeps, "config">) {
  return new URL(deps.config.MARQUEKEY_PUBLIC_URL).hostname;
}

async function routingHostOf(deps: Pick<BaseDeps, "config" | "db">, vendorId: string) {
  const domain = await vendorHostDomain(deps.db);
  if (domain === null) {
    return publicHost(deps);
  }
  const [vendor] = await deps.db.select({ slug: vendors.slug }).from(vendors).where(eq(vendors.id, vendorId));
  return vendor ? `${vendor.slug}.${domain}` : publicHost(deps);
}

function brandDomainView(row: DomainRow, routingHost: string, certificate: HostCertificateView | null) {
  return {
    id: row.id,
    brandId: row.brandId,
    host: row.host,
    purpose: row.purpose,
    source: row.source,
    status: row.status,
    verificationRecord:
      row.source === "dns"
        ? { type: "TXT" as const, name: `${RECORD_PREFIX}.${row.host}`, value: row.verificationToken }
        : null,
    routingRecord: { type: "CNAME" as const, name: row.host, value: routingHost },
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
    graceUntil: row.graceUntil?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    certificate,
  };
}

async function certificateOfHost(db: BaseDeps["db"] | Tx, vendorId: string, host: string) {
  return (await certificatesOfHosts(db, vendorId, [host])).get(host) ?? null;
}

function visibleDomains(principal: Principal) {
  return and(eq(brandDomains.vendorId, principal.vendorId), resellerMatches(brandDomains.resellerId, principal));
}

async function ownedBrandId(db: BaseDeps["db"] | Tx, principal: Principal, brandId: string) {
  const [row] = await db
    .select({ id: brands.id })
    .from(brands)
    .where(
      and(
        eq(brands.vendorId, principal.vendorId),
        resellerMatches(brands.resellerId, principal),
        eq(brands.id, brandId),
      ),
    );
  if (!row) {
    throw new AppError("not_found", defineMessage("brand not found"));
  }
  return row.id;
}

async function ownedDomain(db: BaseDeps["db"] | Tx, principal: Principal, id: string) {
  const [row] = await db
    .select()
    .from(brandDomains)
    .where(and(visibleDomains(principal), eq(brandDomains.id, id)));
  if (!row) {
    throw domainNotFound();
  }
  return row;
}

function eventOf(row: DomainRow, at: Date, data: Record<string, unknown>) {
  return {
    vendorId: row.vendorId,
    resellerId: row.resellerId,
    at,
    data: { domainId: row.id, brandId: row.brandId, host: row.host, purpose: row.purpose, ...data },
  };
}

export async function listBrandDomains(deps: BaseDeps, principal: Principal, brandId: string, request: PageRequest) {
  await ownedBrandId(deps.db, principal, brandId);
  const window = await pageWindow(deps.db, request, "bdom_");
  const rows = await deps.db
    .select()
    .from(brandDomains)
    .where(and(visibleDomains(principal), eq(brandDomains.brandId, brandId), afterPosition(window, DOMAINS_ORDER)))
    .orderBy(...orderOf(DOMAINS_ORDER))
    .limit(window.limit + 1);
  const routingHost = await routingHostOf(deps, principal.vendorId);
  const certificates = await certificatesOfHosts(
    deps.db,
    principal.vendorId,
    rows.map((row) => row.host),
  );
  return toPage(
    rows,
    window,
    (row) => ({ key: row.host, id: row.id }),
    (row) => brandDomainView(row, routingHost, certificates.get(row.host) ?? null),
  );
}

async function assertHostFree(tx: Tx, host: string) {
  const [domain] = await tx
    .select({ id: brandDomains.id })
    .from(brandDomains)
    .where(and(eq(brandDomains.host, host), inArray(brandDomains.status, ["verified", "failing"])))
    .limit(1);
  const [served] = await tx
    .select({ id: productHosts.id })
    .from(productHosts)
    .where(and(eq(productHosts.host, host), or(isNotNull(productHosts.verifiedAt), isNotNull(productHosts.aliasUntil))))
    .limit(1);
  if (domain || served) {
    throw hostTaken(host);
  }
}

export async function createBrandDomain(
  deps: Pick<Deps, "db" | "config" | "now" | "randomBytes">,
  principal: Principal,
  brandId: string,
  input: { host: string; purpose: BrandDomainPurpose },
) {
  const host = normalizeHostname(input.host);
  if (!HOSTNAME.test(host)) {
    throw new AppError(
      "invalid_request",
      defineMessage("host: enter a domain like store.example.com"),
      {},
      { setting: "host" },
    );
  }
  if (host === publicHost(deps)) {
    throw new AppError(
      "invalid_request",
      defineMessage("host: this is the address of the instance"),
      {},
      { setting: "host" },
    );
  }
  const now = deps.now();
  return deps.db
    .transaction(async (tx) => {
      await ownedBrandId(tx, principal, brandId);
      if (input.purpose !== "email") {
        await assertCustomDomainAllowed(tx, principal.vendorId, now);
      }
      await assertHostFree(tx, host);
      const declared =
        (await instanceSetting(tx, "instance.profile")) === "selfhosted" &&
        (await instanceSetting(tx, "installer.hosts")).includes(host);
      const [row] = await tx
        .insert(brandDomains)
        .values({
          id: newId("bdom_", now),
          vendorId: principal.vendorId,
          brandId,
          resellerId: principal.resellerId,
          host,
          purpose: input.purpose,
          source: declared ? "installer" : "dns",
          verificationToken: `marquekey-verify=${deps.randomBytes(24).toString("base64url")}`,
          verifiedAt: declared ? now : null,
          status: declared ? "verified" : "pending",
          createdAt: now,
        })
        .returning();
      if (!row) {
        throw new Error("the domain was not inserted");
      }
      await recordEvent(tx, actorOf(principal), {
        action: "domain.added",
        ...eventOf(row, now, { source: row.source }),
      });
      return brandDomainView(
        row,
        await routingHostOf({ config: deps.config, db: tx }, principal.vendorId),
        await certificateOfHost(tx, principal.vendorId, row.host),
      );
    })
    .catch((error: unknown) => {
      if (!isUniqueViolation(error)) {
        throw error;
      }
      if (failureOf(error).constraint === "brand_domains_brand_purpose") {
        throw new AppError(
          "brand_domain_exists",
          defineMessage("this brand already has a {purpose} domain"),
          { purpose: input.purpose },
          { purpose: input.purpose },
        );
      }
      throw hostTaken(host);
    });
}

async function saveCheck(tx: Tx, actor: Actor, row: DomainRow, verified: boolean, now: Date, graceDays: number) {
  const where = and(eq(brandDomains.vendorId, row.vendorId), eq(brandDomains.id, row.id));
  if (verified) {
    const [saved] = await tx
      .update(brandDomains)
      .set({ lastCheckedAt: now, status: "verified", verifiedAt: row.verifiedAt ?? now, graceUntil: null })
      .where(where)
      .returning();
    if (row.status !== "verified") {
      await recordEvent(tx, actor, { action: "domain.verified", ...eventOf(row, now, { previous: row.status }) });
    }
    return saved ?? row;
  }
  if (row.status !== "verified") {
    const [saved] = await tx.update(brandDomains).set({ lastCheckedAt: now }).where(where).returning();
    return saved ?? row;
  }
  const graceUntil = addDays(now, graceDays);
  const [saved] = await tx
    .update(brandDomains)
    .set({ lastCheckedAt: now, status: "failing", graceUntil })
    .where(where)
    .returning();
  const data = { domainId: row.id, host: row.host, purpose: row.purpose, graceUntil: graceUntil.toISOString() };
  await recordEvent(tx, actor, {
    action: "domain.failed",
    ...eventOf(row, now, { state: "failing", graceUntil: data.graceUntil }),
  });
  await emitNotice(tx, {
    type: "domain.verification_lost",
    vendorId: row.vendorId,
    resellerId: row.resellerId,
    subject: { type: "brand_domain", ref: row.id, name: row.host },
    data,
    dedupeKey: `domain.verification_lost:${row.id}:${now.toISOString()}`,
    at: now,
  });
  return saved ?? row;
}

export async function checkBrandDomain(deps: BaseDeps & { dns: DnsNetwork }, principal: Principal, id: string) {
  const domain = await ownedDomain(deps.db, principal, id);
  const limits = await readSettings(deps.db, ["domains.checksPerWindow", "domains.checkWindowMinutes"]);
  await enforceRateLimit(
    deps.db,
    `brand_domains:check:${principal.vendorId}`,
    { max: limits["domains.checksPerWindow"], seconds: limits["domains.checkWindowMinutes"] * 60 },
    deps.now(),
  );
  if (domain.source !== "dns") {
    const routingHost = await routingHostOf(deps, principal.vendorId);
    const certificate = await certificateOfHost(deps.db, principal.vendorId, domain.host);
    return { domain: brandDomainView(domain, routingHost, certificate), check: { verified: true, reason: null } };
  }
  const check = await verifyDomainTxt(
    deps.dns,
    domain.host,
    `${RECORD_PREFIX}.${domain.host}`,
    domain.verificationToken,
    await dnsLimits(deps.db),
  );
  const now = deps.now();
  const verifying = deps.db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(brandDomains)
      .where(and(eq(brandDomains.vendorId, domain.vendorId), eq(brandDomains.id, domain.id)))
      .for("update");
    if (!current) {
      throw domainNotFound();
    }
    if (!check.verified) {
      const [touched] = await tx
        .update(brandDomains)
        .set({ lastCheckedAt: now })
        .where(and(eq(brandDomains.vendorId, current.vendorId), eq(brandDomains.id, current.id)))
        .returning();
      return touched ?? current;
    }
    return saveCheck(tx, actorOf(principal), current, true, now, 0);
  });
  const saved = await verifying.catch((error: unknown) => {
    throw isUniqueViolation(error) ? hostTaken(domain.host) : error;
  });
  const routingHost = await routingHostOf(deps, principal.vendorId);
  const certificate = await certificateOfHost(deps.db, principal.vendorId, saved.host);
  return {
    domain: brandDomainView(saved, routingHost, certificate),
    check: { verified: check.verified, reason: check.reason },
  };
}

export async function deleteBrandDomain(deps: BaseDeps, principal: Principal, id: string) {
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .delete(brandDomains)
      .where(and(visibleDomains(principal), eq(brandDomains.id, id)))
      .returning();
    if (!row) {
      throw domainNotFound();
    }
    await recordEvent(tx, actorOf(principal), {
      action: "domain.deleted",
      ...eventOf(row, now, { status: row.status }),
    });
  });
  return { status: true as const };
}

async function endGrace(deps: Deps, now: Date) {
  return deps.db.transaction(async (tx) => {
    const failed = await tx
      .update(brandDomains)
      .set({ status: "failed", verifiedAt: null, graceUntil: null })
      .where(and(eq(brandDomains.status, "failing"), lte(brandDomains.graceUntil, now)))
      .returning();
    for (const row of failed) {
      await recordEvent(tx, SYSTEM, { action: "domain.failed", ...eventOf(row, now, { state: "failed" }) });
      await emitNotice(tx, {
        type: "domain.failed",
        vendorId: row.vendorId,
        resellerId: row.resellerId,
        subject: { type: "brand_domain", ref: row.id, name: row.host },
        data: { domainId: row.id, host: row.host, purpose: row.purpose, graceUntil: null },
        dedupeKey: `domain.failed:${row.id}:${now.toISOString()}`,
        at: now,
      });
    }
    const stale = await tx
      .delete(brandDomains)
      .where(
        and(
          eq(brandDomains.status, "pending"),
          lt(brandDomains.createdAt, addDays(now, -(await instanceSetting(tx, "domains.pendingDays")))),
        ),
      )
      .returning();
    for (const row of stale) {
      await recordEvent(tx, SYSTEM, { action: "domain.deleted", ...eventOf(row, now, { reason: "not_verified" }) });
    }
    return { failed: failed.length, removed: stale.length };
  });
}

export async function recheckBrandDomains(deps: Deps) {
  const now = deps.now();
  const ended = await endGrace(deps, now);
  const settings = await readSettings(deps.db, [
    "domains.recheckHours",
    "domains.recheckBatchSize",
    "domains.graceDays",
  ]);
  const due = new Date(now.getTime() - settings["domains.recheckHours"] * 3_600_000);
  const rows = await deps.db
    .select()
    .from(brandDomains)
    .where(
      and(
        eq(brandDomains.source, "dns"),
        inArray(brandDomains.status, ["pending", "verified", "failing", "failed"]),
        or(isNull(brandDomains.lastCheckedAt), lte(brandDomains.lastCheckedAt, due)),
      ),
    )
    .orderBy(sql`${brandDomains.lastCheckedAt} asc nulls first`, brandDomains.id)
    .limit(settings["domains.recheckBatchSize"]);
  const limits = await dnsLimits(deps.db);
  let lost = 0;
  for (const row of rows) {
    const check = await verifyDomainTxt(
      deps.dns,
      row.host,
      `${RECORD_PREFIX}.${row.host}`,
      row.verificationToken,
      limits,
    ).catch(() => null);
    const touch = (db: Deps["db"] | Tx) =>
      db
        .update(brandDomains)
        .set({ lastCheckedAt: now })
        .where(and(eq(brandDomains.vendorId, row.vendorId), eq(brandDomains.id, row.id)));
    await deps.db
      .transaction(async (tx) => {
        const [current] = await tx
          .select()
          .from(brandDomains)
          .where(and(eq(brandDomains.vendorId, row.vendorId), eq(brandDomains.id, row.id)))
          .for("update");
        if (!current) {
          return;
        }
        if (check === null) {
          await touch(tx);
          return;
        }
        const wasLost = !check.verified && current.status === "verified";
        await saveCheck(tx, SYSTEM, current, check.verified, now, settings["domains.graceDays"]);
        lost += wasLost ? 1 : 0;
      })
      .catch(async (error: unknown) => {
        if (!isUniqueViolation(error)) {
          throw error;
        }
        await touch(deps.db);
      });
  }
  return { checked: rows.length, lost, ...ended };
}
