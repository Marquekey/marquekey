import { activations } from "@marquekey/db/activations";
import { floatingLeases } from "@marquekey/db/enterprise/floating";
import { licenses } from "@marquekey/db/licenses";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, isNull, lte, sql } from "drizzle-orm";
import { principalActor, recordEvent } from "../../audit/audit.service.ts";
import type { Deps, Principal, Tx } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../../infra/pagination.ts";
import { ownedLicense, visibleLicenses } from "../../licenses/licenses.view.ts";
import { type LeaseRow, leaseEventBase, releaseLease } from "../floating-pool/floating-pool.service.ts";

const SYSTEM = { type: "system" } as const;

const LEASES_ORDER: Keyset = { sort: floatingLeases.grantedAt, id: floatingLeases.id, direction: "desc" };

type LeaseStatus = "live" | "released" | "expired";

interface HostedLease {
  lease: LeaseRow;
  hostname: string | null;
  instanceJkt: string;
}

function statusOf(lease: LeaseRow, at: Date): LeaseStatus {
  if (lease.releasedAt === null) {
    return lease.expiresAt > at ? "live" : "expired";
  }
  return lease.releasedAt >= lease.expiresAt ? "expired" : "released";
}

function leaseView({ lease, hostname, instanceJkt }: HostedLease, at: Date) {
  return {
    id: lease.id,
    licenseId: lease.licenseId,
    activationId: lease.activationId,
    hostname,
    instanceJkt,
    kind: lease.kind,
    status: statusOf(lease, at),
    grantedAt: lease.grantedAt.toISOString(),
    expiresAt: lease.expiresAt.toISOString(),
    releasedAt: lease.releasedAt?.toISOString() ?? null,
  };
}

const hostedLease = { lease: floatingLeases, hostname: activations.hostname, instanceJkt: activations.instanceJkt };

const activationOfLease = and(
  eq(activations.vendorId, floatingLeases.vendorId),
  eq(activations.productId, floatingLeases.productId),
  eq(activations.mode, floatingLeases.mode),
  eq(activations.id, floatingLeases.activationId),
);

const licenseOfLease = and(
  eq(licenses.vendorId, floatingLeases.vendorId),
  eq(licenses.productId, floatingLeases.productId),
  eq(licenses.mode, floatingLeases.mode),
  eq(licenses.id, floatingLeases.licenseId),
);

export async function listLeases(deps: Deps, principal: Principal, licenseId: string, request: PageRequest) {
  const license = await ownedLicense(deps.db, principal, licenseId, undefined, "read");
  const window = await pageWindow(deps.db, request, "lea_");
  const rows = await deps.db
    .select(hostedLease)
    .from(floatingLeases)
    .innerJoin(activations, activationOfLease)
    .where(
      and(
        eq(floatingLeases.vendorId, license.vendorId),
        eq(floatingLeases.productId, license.productId),
        eq(floatingLeases.mode, license.mode),
        eq(floatingLeases.licenseId, license.id),
        afterPosition(window, LEASES_ORDER),
      ),
    )
    .orderBy(...orderOf(LEASES_ORDER))
    .limit(window.limit + 1);
  const now = deps.now();
  return toPage(
    rows,
    window,
    ({ lease }) => ({ key: lease.grantedAt, id: lease.id }),
    (row) => leaseView(row, now),
  );
}

async function ownedLease(tx: Tx, principal: Principal, id: string) {
  const [found] = await tx
    .select({ ...hostedLease, license: licenses })
    .from(floatingLeases)
    .innerJoin(activations, activationOfLease)
    .innerJoin(licenses, licenseOfLease)
    .where(and(visibleLicenses(principal), eq(floatingLeases.id, id)));
  if (!found) {
    throw new AppError("not_found", defineMessage("lease not found"));
  }
  return found;
}

export async function revokeLease(deps: Deps, principal: Principal, id: string) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const found = await ownedLease(tx, principal, id);
    const released = await releaseLease(tx, principalActor(principal), found.lease, {
      base: leaseEventBase(found.license, now),
      via: "vendor",
    });
    return leaseView({ ...found, lease: released ?? found.lease }, now);
  });
}

export async function expireFloatingLeases(deps: Pick<Deps, "db" | "now">) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const expired = await tx
      .update(floatingLeases)
      .set({ releasedAt: sql`${floatingLeases.expiresAt}` })
      .where(and(isNull(floatingLeases.releasedAt), lte(floatingLeases.expiresAt, now)))
      .returning();
    for (const lease of expired) {
      const [license] = await tx
        .select()
        .from(licenses)
        .where(and(eq(licenses.vendorId, lease.vendorId), eq(licenses.id, lease.licenseId)));
      if (license) {
        await recordEvent(tx, SYSTEM, {
          action: "lease.expired",
          ...leaseEventBase(license, now),
          data: {
            leaseId: lease.id,
            licenseId: lease.licenseId,
            activationId: lease.activationId,
            kind: lease.kind,
            expiresAt: lease.expiresAt.toISOString(),
          },
        });
      }
    }
    return expired.length;
  });
}
