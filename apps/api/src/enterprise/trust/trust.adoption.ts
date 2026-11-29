import { activations } from "@marquekey/db/activations";
import { roots } from "@marquekey/db/trust";
import { addDays } from "@marquekey/platform/time";
import { and, count, eq, gte, isNotNull } from "drizzle-orm";
import { hasEvent, recordEvent } from "../../audit/audit.service.ts";
import { type Deps, scopeOf, type TenantScope } from "../../infra/context.ts";
import { readVendorSettings } from "../../infra/settings.ts";
import { type Db, eventOf, type RootRow } from "../../trust/trust.service.ts";
import { versionReaches } from "../../trust/trust.versions.ts";

const SYSTEM = { type: "system" } as const;
const PERCENT_DECIMALS = 10;

export async function adoptionSettings(db: Db, vendorId: string) {
  const settings = await readVendorSettings(db, vendorId, [
    "trust.rotation.adoptionTargetPercent",
    "trust.rotation.adoptionWindowDays",
  ]);
  return {
    targetPercent: settings["trust.rotation.adoptionTargetPercent"],
    windowDays: settings["trust.rotation.adoptionWindowDays"],
  };
}

async function versionsSeen(deps: Pick<Deps, "now">, db: Db, scope: TenantScope, windowDays: number) {
  return db
    .select({ version: activations.version, seen: count() })
    .from(activations)
    .where(
      and(
        eq(activations.vendorId, scope.vendorId),
        eq(activations.productId, scope.productId),
        eq(activations.mode, scope.mode),
        eq(activations.status, "active"),
        gte(activations.lastSeenAt, addDays(deps.now(), -windowDays)),
      ),
    )
    .groupBy(activations.version);
}

export async function adoptionOf(
  deps: Pick<Deps, "now">,
  db: Db,
  scope: TenantScope,
  root: Pick<RootRow, "id" | "minVersion">,
  settings: { targetPercent: number; windowDays: number },
) {
  const rows = await versionsSeen(deps, db, scope, settings.windowDays);
  const total = rows.reduce((sum, row) => sum + row.seen, 0);
  const withoutVersion = rows.find((row) => row.version === null)?.seen ?? 0;
  const { minVersion } = root;
  const adopted =
    minVersion === null
      ? 0
      : rows.filter((row) => versionReaches(row.version, minVersion)).reduce((sum, row) => sum + row.seen, 0);
  const percent = total === 0 ? 0 : Math.floor((adopted / total) * 100 * PERCENT_DECIMALS) / PERCENT_DECIMALS;
  return {
    rootId: root.id,
    minVersion,
    total,
    adopted,
    left: total - adopted,
    withoutVersion,
    percent,
    isReached: minVersion !== null && (total === 0 || percent >= settings.targetPercent),
  };
}

export async function recordAdoptionReached(deps: Deps) {
  const pending = await deps.db
    .select()
    .from(roots)
    .where(and(eq(roots.status, "active"), isNotNull(roots.minVersion)));
  for (const root of pending) {
    const scope = scopeOf(root);
    const settings = await adoptionSettings(deps.db, root.vendorId);
    const adoption = await adoptionOf(deps, deps.db, scope, root, settings);
    if (!adoption.isReached || adoption.total === 0) {
      continue;
    }
    await deps.db.transaction(async (tx) => {
      const data = { rootId: root.id };
      if (await hasEvent(tx, { vendorId: root.vendorId, action: "root.adoption_reached", data })) {
        return;
      }
      await recordEvent(tx, SYSTEM, {
        action: "root.adoption_reached",
        ...eventOf(scope, deps.now()),
        data: { ...data, minVersion: root.minVersion, percent: adoption.percent, total: adoption.total },
      });
    });
  }
}
