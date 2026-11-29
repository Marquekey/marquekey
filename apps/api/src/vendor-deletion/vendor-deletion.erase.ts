import { rm } from "node:fs/promises";
import { brandDomains } from "@marquekey/db/brands";
import { productHosts } from "@marquekey/db/product-hosts";
import { vendors } from "@marquekey/db/vendors";
import { and, asc, eq, gt, isNotNull, ne, or, type SQL, sql } from "drizzle-orm";
import { vendorArtifactDirectory } from "../artifacts/artifacts.storage.ts";
import { cancelSubscriptionNow } from "../cloud-billing/cloud-billing.subscription.ts";
import { dataFiles } from "../cloud-data/cloud-data.files.ts";
import { vendorDirectory } from "../cloud-data/cloud-data.service.ts";
import {
  markVendorDeleted,
  purgeAtOf,
  releaseExpiredHostReservations,
  startVendorPurge,
} from "../cloud-vendors/cloud-vendors.service.ts";
import { deleteVendorDataKeys } from "../enterprise/cloud/kek/kek.delete.ts";
import type { Actor, Deps, Tx } from "../infra/context.ts";
import { ownerDb, withVendor } from "../infra/db.ts";
import { instanceSetting, readSettings } from "../infra/settings.ts";
import { detachVendorConnections } from "../stripe-connections/stripe-connections.service.ts";

const SYSTEM: Actor = { type: "system" };
const KEPT_TABLES: ReadonlySet<string> = new Set(["vendors", "vendor_kek"]);
const OWNER_TABLES: ReadonlySet<string> = new Set(["events"]);

interface PurgeTable {
  name: string;
  primaryKey: string[];
}

type PurgeStep = PurgeTable[];

interface ForeignKey {
  child: string;
  parent: string;
  onDelete: string;
}

function orderedSteps(tables: readonly PurgeTable[], keys: readonly ForeignKey[]): PurgeStep[] {
  const byName = new Map(tables.map((table) => [table.name, table]));
  const before = new Map(tables.map((table) => [table.name, new Set<string>()]));
  for (const key of keys) {
    if (key.child === key.parent || !byName.has(key.child) || !byName.has(key.parent)) {
      continue;
    }
    const isCascade = key.onDelete === "c";
    before.get(isCascade ? key.parent : key.child)?.add(isCascade ? key.child : key.parent);
  }
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const components: PurgeStep[] = [];
  const visit = (name: string) => {
    index.set(name, index.size);
    low.set(name, index.get(name) ?? 0);
    stack.push(name);
    for (const next of before.get(name) ?? []) {
      if (!index.has(next)) {
        visit(next);
        low.set(name, Math.min(low.get(name) ?? 0, low.get(next) ?? 0));
      } else if (stack.includes(next)) {
        low.set(name, Math.min(low.get(name) ?? 0, index.get(next) ?? 0));
      }
    }
    if (low.get(name) !== index.get(name)) {
      return;
    }
    const component: PurgeTable[] = [];
    for (let member = stack.pop(); member !== undefined; member = stack.pop()) {
      component.push(byName.get(member) as PurgeTable);
      if (member === name) {
        break;
      }
    }
    components.push(component);
  };
  for (const table of tables) {
    if (!index.has(table.name)) {
      visit(table.name);
    }
  }
  return components.reverse();
}

async function purgeSteps(db: Deps["db"] | Tx): Promise<PurgeStep[]> {
  const tables = await db.execute<{ name: string; primary_key: string[] }>(sql`
    select c.relname as name,
           array(
             select a.attname from unnest(i.indkey) with ordinality as k(attnum, position)
             join pg_attribute a on a.attrelid = c.oid and a.attnum = k.attnum
             order by k.position
           ) as primary_key
      from pg_class c
      left join pg_index i on i.indrelid = c.oid and i.indisprimary
     where c.relnamespace = 'public'::regnamespace
       and c.relkind in ('r', 'p')
       and not c.relispartition
       and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'vendor_id' and not a.attisdropped)
     order by c.relname`);
  const keys = await db.execute<{ child: string; parent: string; on_delete: string }>(sql`
    select k.conrelid::regclass::text as child, k.confrelid::regclass::text as parent, k.confdeltype::text as on_delete
      from pg_constraint k
     where k.contype = 'f' and k.conparentid = 0 and k.connamespace = 'public'::regnamespace`);
  return orderedSteps(
    tables.filter((row) => !KEPT_TABLES.has(row.name)).map((row) => ({ name: row.name, primaryKey: row.primary_key })),
    keys.map((row) => ({ child: row.child, parent: row.parent, onDelete: row.on_delete })),
  );
}

function deleteBatch(table: PurgeTable, vendorId: string, limit: number): SQL {
  if (table.primaryKey.length === 0) {
    const name = sql.identifier(table.name);
    return sql`with removed as (
        delete from ${name} where ctid = any(array(select ctid from ${name} where vendor_id = ${vendorId} limit ${limit}))
        returning 1
      ) select count(*)::int as removed from removed`;
  }
  const columns = sql.join(
    table.primaryKey.map((column) => sql.identifier(column)),
    sql`, `,
  );
  const name = sql.identifier(table.name);
  return sql`with removed as (
      delete from ${name} where (${columns}) in (
        select ${columns} from ${name} where vendor_id = ${vendorId} limit ${limit}
      ) returning 1
    ) select count(*)::int as removed from removed`;
}

function deleteComponent(step: PurgeStep, vendorId: string): SQL {
  const parts = step.map(
    (table, position) =>
      sql`${sql.identifier(`d${position}`)} as (delete from ${sql.identifier(table.name)} where vendor_id = ${vendorId} returning 1)`,
  );
  const counts = step.map((_, position) => sql`(select count(*) from ${sql.identifier(`d${position}`)})`);
  return sql`with ${sql.join(parts, sql`, `)} select (${sql.join(counts, sql` + `)})::int as removed`;
}

async function inPurge<T>(deps: Deps, vendorId: string, run: (tx: Tx) => Promise<T>): Promise<T> {
  return deps.db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('marquekey.vendor_purge', ${vendorId}, true)`);
    return run(tx);
  });
}

async function startPurge(deps: Deps, vendorId: string): Promise<boolean> {
  const now = deps.now();
  return deps.db.transaction((tx) =>
    startVendorPurge(tx, vendorId, now, async () => {
      const sources = await tx
        .select({ host: productHosts.host })
        .from(productHosts)
        .where(
          and(
            eq(productHosts.vendorId, vendorId),
            ne(productHosts.source, "external"),
            or(isNotNull(productHosts.verifiedAt), gt(productHosts.aliasUntil, now)),
          ),
        );
      const domains = await tx
        .select({ host: brandDomains.host })
        .from(brandDomains)
        .where(
          and(
            eq(brandDomains.vendorId, vendorId),
            or(eq(brandDomains.status, "verified"), eq(brandDomains.status, "failing")),
          ),
        );
      return [...new Set([...sources, ...domains].map((row) => row.host))].sort();
    }),
  );
}

async function finishPurge(deps: Deps, steps: readonly PurgeStep[], vendorId: string): Promise<boolean> {
  return inPurge(deps, vendorId, async (tx) => {
    for (const table of steps.flat()) {
      const left = await tx.execute(
        sql`select 1 from ${sql.identifier(table.name)} where vendor_id = ${vendorId} limit 1`,
      );
      if (left.length > 0) {
        return false;
      }
    }
    await deleteVendorDataKeys(tx, deps.secrets, vendorId);
    await markVendorDeleted(tx, vendorId);
    return true;
  });
}

async function purgeVendor(
  deps: Deps,
  steps: readonly PurgeStep[],
  vendorId: string,
  budget: { batches: number; batchSize: number },
): Promise<"purged" | "pending" | "skipped"> {
  const scoped = await withVendor(deps, vendorId);
  if (!(await startPurge(scoped, vendorId))) {
    return "skipped";
  }
  await cancelSubscriptionNow(scoped, vendorId);
  await detachVendorConnections(scoped, vendorId, SYSTEM, "abandon").catch((error: unknown) => {
    deps.log("cloud.deletion.stripe_detach_failed", { vendorId, error: String(error) });
  });
  for (const step of steps) {
    for (;;) {
      if (budget.batches <= 0) {
        return "pending";
      }
      const statement =
        step.length === 1
          ? deleteBatch(step[0] as PurgeTable, vendorId, budget.batchSize)
          : deleteComponent(step, vendorId);
      const purging = step.some((table) => OWNER_TABLES.has(table.name)) ? { ...scoped, db: ownerDb(scoped) } : scoped;
      const [row] = await inPurge(purging, vendorId, (tx) => tx.execute<{ removed: number }>(statement));
      const removed = row?.removed ?? 0;
      if (removed > 0) {
        budget.batches -= 1;
      }
      if (step.length > 1 || removed < budget.batchSize) {
        break;
      }
    }
  }
  await rm(vendorDirectory(deps, vendorId), { recursive: true, force: true });
  await rm(vendorArtifactDirectory(deps, vendorId), { recursive: true, force: true });
  await (await dataFiles(deps)).removePrefix(`${vendorId}/`);
  if (!(await finishPurge(scoped, steps, vendorId))) {
    return "pending";
  }
  deps.log("cloud.deletion.purged", { vendorId });
  return "purged";
}

export async function runVendorPurges(deps: Deps): Promise<"skipped" | { purged: number; pending: number }> {
  if ((await instanceSetting(deps.db, "instance.profile")) !== "cloud") {
    return "skipped";
  }
  const now = deps.now();
  await releaseExpiredHostReservations(deps.db, now);
  const due: string[] = [];
  const deleting = await deps.db
    .select({ id: vendors.id, requestedAt: vendors.deletionRequestedAt, reservedUntil: vendors.reservedUntil })
    .from(vendors)
    .where(and(eq(vendors.status, "deleting"), isNotNull(vendors.deletionRequestedAt)))
    .orderBy(asc(vendors.deletionRequestedAt), asc(vendors.id));
  for (const vendor of deleting) {
    const isStarted = vendor.reservedUntil !== null;
    if (isStarted || (vendor.requestedAt !== null && now >= (await purgeAtOf(deps.db, vendor.requestedAt)))) {
      due.push(vendor.id);
    }
  }
  if (due.length === 0) {
    return { purged: 0, pending: 0 };
  }
  const settings = await readSettings(deps.db, ["cloud.deletion.purgeBatchSize", "cloud.deletion.purgeBatchesPerRun"]);
  const budget = {
    batches: settings["cloud.deletion.purgeBatchesPerRun"],
    batchSize: settings["cloud.deletion.purgeBatchSize"],
  };
  const steps = await purgeSteps(deps.db);
  const outcome = { purged: 0, pending: 0 };
  for (const vendorId of due) {
    const result = await purgeVendor(deps, steps, vendorId, budget).catch((error: unknown) => {
      deps.log("cloud.deletion.purge_failed", { vendorId, error: String(error) });
      return "pending" as const;
    });
    if (result !== "skipped") {
      outcome[result] += 1;
    }
  }
  return outcome;
}
