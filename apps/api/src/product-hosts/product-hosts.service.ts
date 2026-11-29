import type { LiveOrTest } from "@marquekey/contracts/primitives";
import type { Db } from "@marquekey/db";
import { HOSTNAME_PATTERN } from "@marquekey/db/domains";
import { productHosts } from "@marquekey/db/product-hosts";
import { resellers } from "@marquekey/db/resellers";
import { isSourceUrl } from "@marquekey/format/schemas";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { addDays } from "@marquekey/platform/time";
import { and, count, eq, gt, isNotNull, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { assertCustomDomainAllowed } from "../cloud-plans/cloud-plans.limits.ts";
import { assertLiveWrite } from "../infra/authz.ts";
import { type Actor, actorOf, type BaseDeps, type Deps, type Principal, type Tx } from "../infra/context.ts";
import { type DnsNetwork, dnsLimits, normalizeHostname, verifyDomainTxt } from "../infra/dns.ts";
import { AppError, isUniqueViolation } from "../infra/errors.ts";
import { certificatesOfHosts, type HostCertificateView } from "../infra/host-certificates.ts";
import { isUnderVendorHostDomain, srcUrlOf, vendorSourceUrl } from "../infra/host-routing.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { ownedProduct, type ProductRow } from "../infra/products.ts";
import { enforceRateLimit } from "../infra/rate-limit.ts";
import { resellerMatches } from "../infra/scope.ts";
import { instanceSetting, readSettings } from "../infra/settings.ts";
import { emitNotice } from "../notifications/notifications.service.ts";
import { aliasUntilFor, hostOfSrc, publicHostOf } from "../products/products.service.ts";

type HostRow = typeof productHosts.$inferSelect;

const HOSTS_ORDER: Keyset = { sort: productHosts.host, id: productHosts.id, direction: "asc" };
const RECORD_PREFIX = "_marquekey";
const HOSTNAME = new RegExp(HOSTNAME_PATTERN);
const HOST_NOT_FOUND = defineMessage("host not found");

function statusOf(row: HostRow, now: Date) {
  if (row.verifiedAt) {
    return "verified" as const;
  }
  return row.aliasUntil !== null && row.aliasUntil > now ? ("alias" as const) : ("pending" as const);
}

export function hostView(row: HostRow, now: Date, certificate: HostCertificateView | null = null) {
  return {
    id: row.id,
    host: row.host,
    mode: row.mode as "test" | "live" | null,
    source: row.source,
    status: statusOf(row, now),
    verificationRecord:
      row.source === "txt" || row.source === "external"
        ? { type: "TXT" as const, name: `${RECORD_PREFIX}.${row.host}`, value: row.verificationToken }
        : null,
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
    aliasUntil: row.aliasUntil?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    certificate,
  };
}

function sourceOf(declared: boolean, isExternal: boolean) {
  if (isExternal) {
    return "external" as const;
  }
  return declared ? ("installer" as const) : ("txt" as const);
}

function assertMayWriteHost(principal: Principal, mode: string | null, productId: string) {
  if (mode === null || mode === "live") {
    assertLiveWrite(principal, "product_hosts:manage", "catalog_requires_live", productId);
  }
}

async function hostEvent(
  tx: Tx,
  actor: Actor,
  host: { vendorId: string; productId: string; mode: string | null; resellerId?: string | null },
  action: "host.added" | "host.verified" | "host.verification_lost" | "host.removed" | "host.alias_ended",
  at: Date,
  data: Record<string, unknown>,
) {
  if (host.mode === "test") {
    await recordEvent(tx, actor, {
      action,
      vendorId: host.vendorId,
      productId: host.productId,
      resellerId: host.resellerId ?? null,
      mode: "test",
      at,
      data,
    });
    return;
  }
  await recordEvent(tx, actor, {
    action,
    vendorId: host.vendorId,
    resellerId: host.resellerId ?? null,
    at,
    data: { productId: host.productId, ...data },
  });
}

async function assertHostFree(tx: Tx, host: string, exceptId: string | null) {
  const [taken] = await tx
    .select({ id: productHosts.id })
    .from(productHosts)
    .where(
      and(
        eq(productHosts.host, host),
        or(isNotNull(productHosts.verifiedAt), isNotNull(productHosts.aliasUntil)),
        exceptId === null ? undefined : ne(productHosts.id, exceptId),
      ),
    )
    .limit(1);
  if (taken) {
    throw new AppError("host_taken", defineMessage("{host} is already used"), { host }, { setting: "host" });
  }
}

function visibleHosts(principal: Principal, productId?: string) {
  return and(
    eq(productHosts.vendorId, principal.vendorId),
    productId === undefined ? undefined : eq(productHosts.productId, productId),
    or(isNull(productHosts.mode), eq(productHosts.mode, principal.mode)),
    principal.resellerId === null ? isNull(productHosts.resellerId) : eq(productHosts.resellerId, principal.resellerId),
  );
}

async function ownedHost(db: BaseDeps["db"], principal: Principal, id: string) {
  const [row] = await db
    .select()
    .from(productHosts)
    .where(and(visibleHosts(principal), eq(productHosts.id, id), isNull(productHosts.retiredAt)));
  const allowed = principal.productIds;
  if (!row || (allowed && !allowed.includes(row.productId))) {
    throw new AppError("not_found", HOST_NOT_FOUND);
  }
  return row;
}

export async function listHosts(deps: BaseDeps, principal: Principal, productId: string, request: PageRequest) {
  await ownedProduct(deps.db, principal, productId);
  const window = await pageWindow(deps.db, request, "host_");
  const now = deps.now();
  const rows = await deps.db
    .select()
    .from(productHosts)
    .where(and(visibleHosts(principal, productId), afterPosition(window, HOSTS_ORDER)))
    .orderBy(...orderOf(HOSTS_ORDER))
    .limit(window.limit + 1);
  const certificates = await certificatesOfHosts(
    deps.db,
    principal.vendorId,
    rows.map((row) => row.host),
  );
  return toPage(
    rows,
    window,
    (row) => ({ key: row.host, id: row.id }),
    (row) => hostView(row, now, certificates.get(row.host) ?? null),
  );
}

export async function createHost(
  deps: Pick<Deps, "db" | "config" | "now" | "randomBytes">,
  principal: Principal,
  productId: string,
  input: { host: string; mode?: "test" | "live" | null | undefined; isExternal?: boolean | undefined },
) {
  const isReseller = principal.resellerId !== null;
  const mode = isReseller ? principal.mode : (input.mode ?? null);
  const isExternal = !isReseller && input.isExternal === true;
  assertMayWriteHost(principal, mode, productId);
  const host = normalizeHostname(input.host);
  if (!HOSTNAME.test(host)) {
    throw new AppError(
      "invalid_request",
      defineMessage("host: enter a domain like licenses.example.com"),
      {},
      { setting: "host" },
    );
  }
  if (host === publicHostOf(deps)) {
    throw new AppError(
      "invalid_request",
      defineMessage("host: this is the address of the instance"),
      {},
      { setting: "host" },
    );
  }
  if (await isUnderVendorHostDomain(deps.db, host)) {
    throw new AppError(
      "invalid_request",
      defineMessage("host: this domain is reserved for the vendor addresses"),
      {},
      { setting: "host" },
    );
  }
  const now = deps.now();
  return deps.db
    .transaction(async (tx) => {
      await ownedProduct(tx, principal, productId, "update");
      if (!isExternal) {
        await assertCustomDomainAllowed(tx, principal.vendorId, now);
      }
      const limit = await instanceSetting(tx, "productHosts.maxPerProduct");
      const [counted] = await tx
        .select({ total: count() })
        .from(productHosts)
        .where(
          and(
            eq(productHosts.vendorId, principal.vendorId),
            eq(productHosts.productId, productId),
            resellerMatches(productHosts.resellerId, principal),
            isNull(productHosts.retiredAt),
          ),
        );
      if ((counted?.total ?? 0) >= limit) {
        throw new AppError(
          "catalog_limit_reached",
          defineMessage("this product already has {limit} hosts"),
          { limit },
          { limit },
        );
      }
      const declared =
        !isExternal &&
        (await instanceSetting(tx, "instance.profile")) === "selfhosted" &&
        (await instanceSetting(tx, "installer.hosts")).includes(host);
      if (declared) {
        await assertHostFree(tx, host, null);
      }
      const [row] = await tx
        .insert(productHosts)
        .values({
          id: newId("host_", now),
          vendorId: principal.vendorId,
          productId,
          mode,
          resellerId: principal.resellerId,
          host,
          source: sourceOf(declared, isExternal),
          verificationToken: `marquekey-verify=${deps.randomBytes(24).toString("base64url")}`,
          verifiedAt: declared ? now : null,
          createdAt: now,
        })
        .returning();
      if (!row) {
        throw new Error("the host was not inserted");
      }
      await hostEvent(tx, actorOf(principal), row, "host.added", now, { hostId: row.id, host, source: row.source });
      return hostView(row, now);
    })
    .catch((error: unknown) => {
      throw isUniqueViolation(error)
        ? new AppError("host_taken", defineMessage("{host} is already used"), { host }, { setting: "host" })
        : error;
    });
}

export async function checkHost(deps: BaseDeps & { dns: DnsNetwork }, principal: Principal, id: string) {
  const host = await ownedHost(deps.db, principal, id);
  assertMayWriteHost(principal, host.mode, host.productId);
  const limits = await readSettings(deps.db, ["productHosts.checksPerWindow", "productHosts.checkWindowMinutes"]);
  await enforceRateLimit(
    deps.db,
    `product_hosts:check:${principal.vendorId}`,
    { max: limits["productHosts.checksPerWindow"], seconds: limits["productHosts.checkWindowMinutes"] * 60 },
    deps.now(),
  );
  if (host.source === "installer") {
    return { host: hostView(host, deps.now()), check: { verified: host.verifiedAt !== null, reason: null } };
  }
  const check = await verifyDomainTxt(
    deps.dns,
    host.host,
    `${RECORD_PREFIX}.${host.host}`,
    host.verificationToken,
    await dnsLimits(deps.db),
  );
  const now = deps.now();
  const isNewlyVerified = check.verified && host.verifiedAt === null;
  const updated = await deps.db
    .transaction(async (tx) => {
      if (isNewlyVerified) {
        await assertHostFree(tx, host.host, host.id);
      }
      const [saved] = await tx
        .update(productHosts)
        .set({
          lastCheckedAt: now,
          ...(check.verified && { failedChecks: 0 }),
          ...(isNewlyVerified && { verifiedAt: now, aliasUntil: null }),
        })
        .where(and(eq(productHosts.vendorId, principal.vendorId), eq(productHosts.id, host.id)))
        .returning();
      if (isNewlyVerified) {
        await hostEvent(tx, actorOf(principal), host, "host.verified", now, {
          hostId: host.id,
          host: host.host,
          state: "verified",
        });
      }
      return saved ?? host;
    })
    .catch((error: unknown) => {
      throw isUniqueViolation(error)
        ? new AppError("host_taken", defineMessage("{host} is already used"), { host: host.host }, { setting: "host" })
        : error;
    });
  return { host: hostView(updated, now), check: { verified: check.verified, reason: check.reason } };
}

export async function deleteHost(
  deps: BaseDeps & Pick<Deps, "config">,
  principal: Principal,
  id: string,
  keepAlias: boolean,
) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const host = await ownedHost(tx, principal, id);
    const productId = host.productId;
    const product = await ownedProduct(tx, principal, productId);
    assertMayWriteHost(principal, host.mode, host.productId);
    if (product.srcUrl !== null && hostOfSrc(product.srcUrl, deps) === host.host) {
      throw new AppError(
        "host_in_use",
        defineMessage("{host} is the src of this product; change src first"),
        { host: host.host },
        { host: host.host, isSrc: true },
      );
    }
    const usage = await aliasUntilFor(tx, principal.vendorId, productId, host.host, publicHostOf(deps), now);
    if (usage.total > 0 && !keepAlias) {
      throw new AppError(
        "host_in_use",
        defineMessage("{count} documents in use were signed with {host}"),
        { count: usage.total, host: host.host },
        { count: usage.total, host: host.host },
      );
    }
    const where = and(eq(productHosts.vendorId, principal.vendorId), eq(productHosts.id, host.id));
    if (usage.total > 0 && usage.aliasUntil) {
      await tx
        .update(productHosts)
        .set({ verifiedAt: null, aliasUntil: usage.aliasUntil, retiredAt: now })
        .where(where);
    } else {
      await tx.delete(productHosts).where(where);
    }
    await hostEvent(tx, actorOf(principal), host, "host.removed", now, {
      hostId: host.id,
      host: host.host,
      alias: usage.total > 0,
      aliasUntil: usage.aliasUntil?.toISOString() ?? null,
    });
    return { status: true as const };
  });
}

export async function recheckProductHosts(deps: Deps) {
  const now = deps.now();
  const settings = await readSettings(deps.db, [
    "productHosts.recheckFailures",
    "productHosts.recheckBatchSize",
    "productHosts.pendingDays",
  ]);
  const system: Actor = { type: "system" };
  const expired = await deps.db.transaction(async (tx) => {
    const rows = await tx
      .delete(productHosts)
      .where(and(isNotNull(productHosts.retiredAt), lte(productHosts.aliasUntil, now)))
      .returning();
    const stale = await tx
      .delete(productHosts)
      .where(
        and(
          isNull(productHosts.verifiedAt),
          isNull(productHosts.aliasUntil),
          isNull(productHosts.retiredAt),
          lt(productHosts.createdAt, addDays(now, -settings["productHosts.pendingDays"])),
        ),
      )
      .returning();
    for (const row of rows) {
      await hostEvent(tx, system, row, "host.removed", now, { hostId: row.id, host: row.host, reason: "alias_ended" });
    }
    for (const row of stale) {
      await hostEvent(tx, system, row, "host.removed", now, { hostId: row.id, host: row.host, reason: "not_verified" });
    }
    const cleared = await tx
      .update(productHosts)
      .set({ aliasUntil: null })
      .where(and(isNull(productHosts.retiredAt), isNull(productHosts.verifiedAt), lte(productHosts.aliasUntil, now)))
      .returning();
    for (const row of cleared) {
      await hostEvent(tx, system, row, "host.alias_ended", now, { hostId: row.id, host: row.host });
    }
    return rows.length + stale.length;
  });
  const rows = await deps.db
    .select()
    .from(productHosts)
    .where(and(eq(productHosts.source, "txt"), isNotNull(productHosts.verifiedAt), isNull(productHosts.retiredAt)))
    .orderBy(sql`${productHosts.lastCheckedAt} asc nulls first`)
    .limit(settings["productHosts.recheckBatchSize"]);
  const limits = await dnsLimits(deps.db);
  let lost = 0;
  for (const host of rows) {
    const check = await verifyDomainTxt(
      deps.dns,
      host.host,
      `${RECORD_PREFIX}.${host.host}`,
      host.verificationToken,
      limits,
    ).catch(() => null);
    const stillVerified = check?.verified === true;
    const failedChecks = stillVerified ? 0 : host.failedChecks + 1;
    const losesIt = !stillVerified && failedChecks >= settings["productHosts.recheckFailures"];
    await deps.db.transaction(async (tx) => {
      if (!losesIt) {
        await tx
          .update(productHosts)
          .set({ lastCheckedAt: now, failedChecks })
          .where(and(eq(productHosts.vendorId, host.vendorId), eq(productHosts.id, host.id)));
        return;
      }
      const usage = await aliasUntilFor(tx, host.vendorId, host.productId, host.host, publicHostOf(deps), now);
      await tx
        .update(productHosts)
        .set({ lastCheckedAt: now, failedChecks, verifiedAt: null, aliasUntil: usage.aliasUntil })
        .where(and(eq(productHosts.vendorId, host.vendorId), eq(productHosts.id, host.id)));
      await hostEvent(tx, system, host, "host.verification_lost", now, {
        hostId: host.id,
        host: host.host,
        aliasUntil: usage.aliasUntil?.toISOString() ?? null,
      });
      const product = await ownedProduct(
        tx,
        { vendorId: host.vendorId, apiKey: null, productIds: null },
        host.productId,
      );
      await emitNotice(tx, {
        type: "host.verification_lost",
        vendorId: host.vendorId,
        resellerId: host.resellerId,
        subject: { type: "product", ref: product.id, name: product.name },
        data: { hostId: host.id, host: host.host, aliasUntil: usage.aliasUntil?.toISOString() ?? null },
        dedupeKey: `host.verification_lost:${host.id}:${now.toISOString()}`,
        at: now,
      });
    });
    lost += losesIt ? 1 : 0;
  }
  return { checked: rows.length, lost, expired };
}

export async function productSrc(
  deps: Pick<BaseDeps, "db" | "config">,
  product: ProductRow,
  mode: LiveOrTest,
  resellerId: string | null = null,
): Promise<string> {
  if (resellerId !== null) {
    const [reseller] = await deps.db
      .select({ host: productHosts.host })
      .from(productHosts)
      .innerJoin(
        resellers,
        and(eq(resellers.vendorId, productHosts.vendorId), eq(resellers.id, productHosts.resellerId)),
      )
      .where(
        and(
          eq(productHosts.vendorId, product.vendorId),
          eq(productHosts.productId, product.id),
          eq(productHosts.resellerId, resellerId),
          ne(productHosts.source, "external"),
          isNotNull(productHosts.verifiedAt),
          isNull(productHosts.retiredAt),
        ),
      )
      .orderBy(sql`${productHosts.id} = ${resellers.srcHostId} desc`, productHosts.host)
      .limit(1);
    return reseller ? srcUrlOf(reseller.host) : deps.config.MARQUEKEY_PUBLIC_URL;
  }
  if (product.srcUrl === null || !isSourceUrl(product.srcUrl)) {
    return deps.config.MARQUEKEY_PUBLIC_URL;
  }
  const [host] = await deps.db
    .select({ id: productHosts.id })
    .from(productHosts)
    .where(
      and(
        eq(productHosts.vendorId, product.vendorId),
        eq(productHosts.productId, product.id),
        eq(productHosts.host, new URL(product.srcUrl).hostname),
        or(isNull(productHosts.mode), eq(productHosts.mode, mode)),
        isNotNull(productHosts.verifiedAt),
      ),
    );
  if (host || product.srcUrl === (await vendorSourceUrl(deps.db, product.vendorId))) {
    return product.srcUrl;
  }
  return deps.config.MARQUEKEY_PUBLIC_URL;
}

export async function hostServes(
  db: Db | Tx,
  hostname: string,
  now: Date,
  mode?: LiveOrTest,
): Promise<{ vendorId: string; productId: string; mode: string | null; resellerId: string | null } | null> {
  const [row] = await db
    .select()
    .from(productHosts)
    .where(
      and(
        eq(productHosts.host, hostname),
        ne(productHosts.source, "external"),
        or(isNotNull(productHosts.verifiedAt), gt(productHosts.aliasUntil, now)),
      ),
    );
  if (!row || (mode !== undefined && row.mode !== null && row.mode !== mode)) {
    return null;
  }
  return { vendorId: row.vendorId, productId: row.productId, mode: row.mode, resellerId: row.resellerId };
}
