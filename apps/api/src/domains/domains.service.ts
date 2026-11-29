import { domains, HOSTNAME_PATTERN } from "@marquekey/db/domains";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, eq } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import type { BaseDeps, Deps, Principal } from "../infra/context.ts";
import { type DnsNetwork, dnsLimits, normalizeHostname, verifyDomainTxt } from "../infra/dns.ts";
import { AppError, isUniqueViolation } from "../infra/errors.ts";
import { identityExtensions } from "../infra/identity.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { enforceRateLimit } from "../infra/rate-limit.ts";
import { readSettings } from "../infra/settings.ts";

const DOMAINS_ORDER: Keyset = { sort: domains.hostname, id: domains.id, direction: "asc" };

const RECORD_PREFIX = "_marquekey-verify";
const HOSTNAME = new RegExp(HOSTNAME_PATTERN);

type DomainRow = typeof domains.$inferSelect;

function domainView(domain: DomainRow) {
  return {
    id: domain.id,
    hostname: domain.hostname,
    status: domain.verifiedAt ? ("verified" as const) : ("pending" as const),
    verificationRecord: {
      type: "TXT" as const,
      name: `${RECORD_PREFIX}.${domain.hostname}`,
      value: domain.verificationToken,
    },
    verifiedAt: domain.verifiedAt?.toISOString() ?? null,
    lastCheckedAt: domain.lastCheckedAt?.toISOString() ?? null,
    createdAt: domain.createdAt.toISOString(),
  };
}

function domainNotFound() {
  return new AppError("not_found", defineMessage("domain not found"));
}

export async function listDomains(deps: BaseDeps, principal: Principal, request: PageRequest) {
  const window = await pageWindow(deps.db, request, "dom_");
  const rows = await deps.db
    .select()
    .from(domains)
    .where(and(eq(domains.vendorId, principal.vendorId), afterPosition(window, DOMAINS_ORDER)))
    .orderBy(...orderOf(DOMAINS_ORDER))
    .limit(window.limit + 1);
  return toPage(rows, window, (row) => ({ key: row.hostname, id: row.id }), domainView);
}

export async function createDomain(
  deps: Pick<Deps, "db" | "config" | "now" | "randomBytes">,
  principal: Principal,
  input: { hostname: string },
) {
  const hostname = normalizeHostname(input.hostname);
  if (!HOSTNAME.test(hostname)) {
    throw new AppError(
      "invalid_request",
      defineMessage("hostname: enter a domain like example.com"),
      {},
      { setting: "hostname" },
    );
  }
  if (hostname === new URL(deps.config.MARQUEKEY_PUBLIC_URL).hostname) {
    throw new AppError(
      "invalid_request",
      defineMessage("hostname: this is the address of the instance"),
      {},
      { setting: "hostname" },
    );
  }
  const now = deps.now();
  const row = {
    id: newId("dom_", now),
    vendorId: principal.vendorId,
    hostname,
    verificationToken: `marquekey-verify=${deps.randomBytes(24).toString("base64url")}`,
    verifiedAt: null,
    lastCheckedAt: null,
    createdAt: now,
  };
  await deps.db
    .transaction(async (tx) => {
      await tx.insert(domains).values(row);
      await recordEvent(
        tx,
        { type: "user", id: principal.userId },
        { action: "domain.created", vendorId: principal.vendorId, at: now, data: { domainId: row.id, hostname } },
      );
    })
    .catch((error: unknown) => {
      throw isUniqueViolation(error)
        ? new AppError(
            "domain_exists",
            defineMessage("{hostname} is already added"),
            { hostname },
            { setting: "hostname" },
          )
        : error;
    });
  return domainView(row);
}

async function ownedDomain(deps: BaseDeps, principal: Principal, id: string) {
  const [row] = await deps.db
    .select()
    .from(domains)
    .where(and(eq(domains.vendorId, principal.vendorId), eq(domains.id, id)));
  if (!row) {
    throw domainNotFound();
  }
  return row;
}

export async function checkDomain(deps: BaseDeps & { dns: DnsNetwork }, principal: Principal, id: string) {
  const domain = await ownedDomain(deps, principal, id);
  const limits = await readSettings(deps.db, ["domains.checksPerWindow", "domains.checkWindowMinutes"]);
  const window = { max: limits["domains.checksPerWindow"], seconds: limits["domains.checkWindowMinutes"] * 60 };
  await enforceRateLimit(deps.db, `domains:check:${principal.vendorId}`, window, deps.now());
  const check = await verifyDomainTxt(
    deps.dns,
    domain.hostname,
    `${RECORD_PREFIX}.${domain.hostname}`,
    domain.verificationToken,
    await dnsLimits(deps.db),
  );
  const now = deps.now();
  const isNewlyVerified = check.verified && !domain.verifiedAt;
  const updated = await deps.db.transaction(async (tx) => {
    const [saved] = await tx
      .update(domains)
      .set({ lastCheckedAt: now, ...(isNewlyVerified && { verifiedAt: now }) })
      .where(and(eq(domains.vendorId, principal.vendorId), eq(domains.id, domain.id)))
      .returning();
    if (isNewlyVerified) {
      await recordEvent(
        tx,
        { type: "user", id: principal.userId },
        { action: "domain.verified", vendorId: principal.vendorId, at: now, data: { domainId: domain.id } },
      );
    }
    return saved ?? domain;
  });
  return { domain: domainView(updated), check: { verified: check.verified, reason: check.reason } };
}

export async function deleteDomain(deps: BaseDeps, principal: Principal, id: string) {
  await deps.db.transaction(async (tx) => {
    const [owned] = await tx
      .select({ id: domains.id, hostname: domains.hostname, vendorId: domains.vendorId })
      .from(domains)
      .where(and(eq(domains.vendorId, principal.vendorId), eq(domains.id, id)))
      .for("update");
    if (owned) {
      for (const extension of await identityExtensions()) {
        await extension.beforeDomainDeleted(tx, deps, principal, owned);
      }
    }
    const [row] = await tx
      .delete(domains)
      .where(and(eq(domains.vendorId, principal.vendorId), eq(domains.id, id)))
      .returning({ id: domains.id, hostname: domains.hostname });
    if (!row) {
      throw domainNotFound();
    }
    await recordEvent(
      tx,
      { type: "user", id: principal.userId },
      { action: "domain.deleted", vendorId: principal.vendorId, at: deps.now(), data: { domainId: row.id } },
    );
  });
  return { status: true as const };
}
