import { activations } from "@marquekey/db/activations";
import { defineMessage } from "@marquekey/i18n";
import { and, eq } from "drizzle-orm";
import type { ActivationRow } from "../activations/activations.documents.ts";
import { activationBundle } from "../activations/activations.offline.ts";
import { deactivateActivation, placeRules } from "../activations/activations.service.ts";
import type { Actor, Deps, Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { vendorSetting } from "../infra/settings.ts";
import { type LicenseRow, licenseForDocument } from "../licenses/licenses.documents.ts";
import { latestUsages } from "../usage/usage.limits.ts";
import { assertOfflineIncluded, assertPortalOffline } from "./portal.offline.ts";
import {
  assertPortalEnabled,
  managerOf,
  type PortalBuyer,
  type PortalRequest,
  portalBuyer,
  portalLicenseRow,
  visibleLicenseRow,
} from "./portal.service.ts";

const ACTIVATIONS_ORDER: Keyset = { sort: activations.firstSeenAt, id: activations.id, direction: "desc" };

function activationNotFound() {
  return new AppError("not_found", defineMessage("activation not found"));
}

function activationsOf(license: Pick<LicenseRow, "vendorId" | "productId" | "mode" | "id">) {
  return and(
    eq(activations.vendorId, license.vendorId),
    eq(activations.productId, license.productId),
    eq(activations.mode, license.mode),
    eq(activations.licenseId, license.id),
  );
}

async function activationViews(deps: Deps, tx: Tx, license: LicenseRow, rows: readonly ActivationRow[]) {
  const showUsage = await vendorSetting(tx, license.vendorId, "portal.showUsage");
  const latest = showUsage
    ? await latestUsages(
        tx,
        license,
        rows.map((row) => row.id),
      )
    : [];
  const { holdsPlace } = await placeRules(tx, license);
  const now = deps.now();
  return rows.map((row) => {
    const usage = latest.find((entry) => entry.activationId === row.id);
    return {
      id: row.id,
      licenseId: row.licenseId,
      status: row.status,
      hostname: row.hostname,
      version: row.version,
      isOffline: row.isOffline,
      firstSeenAt: row.firstSeenAt.toISOString(),
      lastSeenAt: row.lastSeenAt.toISOString(),
      documentExpiresAt: row.documentExpiresAt?.toISOString() ?? null,
      deactivatedAt: row.deactivatedAt?.toISOString() ?? null,
      holdsPlace:
        row.status === "active" ||
        (holdsPlace && row.slotReleasedAt === null && row.documentExpiresAt !== null && row.documentExpiresAt > now),
      usage: showUsage ? (usage?.usage ?? {}) : null,
      usageReportedAt: usage?.reportedAt.toISOString() ?? null,
    };
  });
}

export async function listPortalActivations(deps: Deps, request: PortalRequest, licenseId: string, page: PageRequest) {
  const portal = await portalBuyer(deps, request);
  const row = await portalLicenseRow(deps, portal, licenseId);
  assertPortalEnabled(row);
  const { license } = row;
  const window = await pageWindow(deps.db, page, "act_");
  const rows = await deps.db
    .select()
    .from(activations)
    .where(and(activationsOf(license), afterPosition(window, ACTIVATIONS_ORDER)))
    .orderBy(...orderOf(ACTIVATIONS_ORDER))
    .limit(window.limit + 1);
  const views = await deps.db.transaction((tx) => activationViews(deps, tx, license, rows.slice(0, window.limit)));
  return toPage(
    rows,
    window,
    (row) => ({ key: row.firstSeenAt, id: row.id }),
    (row) => views.find((view) => view.id === row.id) as (typeof views)[number],
  );
}

async function managedActivation(deps: Deps, request: PortalRequest, activationId: string) {
  const portal = await portalBuyer(deps, request);
  const [activation] = await deps.db
    .select()
    .from(activations)
    .where(
      and(
        eq(activations.vendorId, portal.host.vendorId),
        eq(activations.mode, portal.host.mode),
        eq(activations.id, activationId),
      ),
    );
  const row = activation ? await visibleLicenseRow(deps, portal, activation.licenseId) : null;
  if (!activation || !row) {
    throw activationNotFound();
  }
  assertPortalEnabled(row);
  managerOf(portal, row);
  return { portal, row, activation };
}

function actorOf(portal: PortalBuyer): Actor {
  return { type: "store_customer", id: portal.buyer.id };
}

export async function deactivatePortalActivation(deps: Deps, request: PortalRequest, activationId: string) {
  const { portal, activation } = await managedActivation(deps, request, activationId);
  return deps.db.transaction(async (tx) => {
    const license = await licenseForDocument(tx, activation, "update");
    const [current] = await tx
      .select()
      .from(activations)
      .where(and(activationsOf(license), eq(activations.id, activation.id)));
    if (!current) {
      throw activationNotFound();
    }
    const updated = await deactivateActivation(tx, current, { actor: actorOf(portal), via: "lost", at: deps.now() });
    const [view] = await activationViews(deps, tx, license, [updated ?? current]);
    return view as NonNullable<typeof view>;
  });
}

export async function downloadPortalBundle(deps: Deps, request: PortalRequest, activationId: string) {
  const { row, activation } = await managedActivation(deps, request, activationId);
  assertPortalOffline(row);
  assertOfflineIncluded(row);
  return deps.db.transaction(async (tx) => activationBundle(deps, tx, activation));
}
