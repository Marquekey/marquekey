import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { ReservedSql, Sql } from "postgres";
import { API_ROLE, runtimeRoleStatements, WORKER_ROLE } from "../rls.ts";
import { createTestDatabase, inRollback, migrateForTests } from "../testing/database.ts";
import { createFixtureContext, type FixtureContext } from "../testing/fixtures.ts";
import { pgFailure } from "../testing/pg-errors.ts";
import { makeProduct } from "../testing/products.factory.ts";
import { makeVendor } from "../testing/vendors.factory.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sql: Sql;

before(async () => {
  database = await createTestDatabase("events");
  await migrateForTests(database.url);
  sql = database.sql;
});

after(async () => {
  await database.drop();
});

async function tenant(): Promise<FixtureContext> {
  const ctx = createFixtureContext(sql);
  await makeVendor(ctx);
  await makeProduct(ctx);
  return ctx;
}

async function insertEvent(tx: Sql | ReservedSql, ctx: FixtureContext, id: string, at: Date, mode = "test") {
  await tx`insert into events (id, vendor_id, product_id, mode, at, actor_type, action)
    values (${id}, ${ctx.tenant.vendorId}, ${ctx.tenant.productId}, ${mode}, ${at.toISOString()}, 'system', 'license.created')`;
}

async function partitionsOf(tx: ReservedSql, ids: string[]) {
  const rows = await tx<{ partition: string; id: string }[]>`select tableoid::regclass::text as partition, id
    from events where id in ${tx(ids)} order by id`;
  return rows.map((row) => ({ partition: row.partition, id: row.id }));
}

test("events, request_logs and usage_reports are partitioned by range with a DEFAULT partition", async () => {
  const rows = await sql<{ parent: string; key: string; partition: string }[]>`
    select p.partrelid::regclass::text as parent, pg_get_partkeydef(p.partrelid) as key, c.relname::text as partition
      from pg_partitioned_table p
      join pg_inherits i on i.inhparent = p.partrelid
      join pg_class c on c.oid = i.inhrelid
     order by parent`;
  assert.deepEqual(
    rows.map((row) => ({ ...row })),
    [
      { parent: "events", key: "RANGE (at)", partition: "events_default" },
      { parent: "request_logs", key: "RANGE (at)", partition: "request_logs_default" },
      { parent: "usage_reports", key: "RANGE (reported_at)", partition: "usage_reports_default" },
    ],
  );
});

test("ensure_month_partitions creates the months ahead and moves rows out of DEFAULT", async () => {
  const ctx = await tenant();
  const now = new Date();
  const thisMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 15));
  const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15));
  const suffix = `${thisMonth.getUTCFullYear()}${String(thisMonth.getUTCMonth() + 1).padStart(2, "0")}`;
  const result = await inRollback(sql, async (tx) => {
    await insertEvent(tx, ctx, "evt_month_a", thisMonth);
    await insertEvent(tx, ctx, "evt_month_b", lastMonth);
    const before = await partitionsOf(tx, ["evt_month_a", "evt_month_b"]);
    await tx`select ensure_month_partitions('events', 1)`;
    await tx`select ensure_month_partitions('events', 1)`;
    const after = await partitionsOf(tx, ["evt_month_a", "evt_month_b"]);
    const children = await tx<{ name: string }[]>`select c.relname::text as name from pg_inherits i
      join pg_class c on c.oid = i.inhrelid where i.inhparent = 'events'::regclass order by name`;
    return { before, after, children: children.map((row) => row.name) };
  });
  assert.deepEqual(result.before, [
    { partition: "events_default", id: "evt_month_a" },
    { partition: "events_default", id: "evt_month_b" },
  ]);
  assert.deepEqual(result.after, [
    { partition: `events_${suffix}`, id: "evt_month_a" },
    { partition: "events_default", id: "evt_month_b" },
  ]);
  assert.equal(result.children.length, 3);
});

test("events are append-only: updates and deletes fail", async () => {
  const ctx = await tenant();
  await insertEvent(sql, ctx, "evt_append_a", new Date());
  assert.equal(
    (await pgFailure(sql`update events set action = 'license.revoked' where id = 'evt_append_a'`))?.code,
    "42501",
  );
  assert.equal((await pgFailure(sql`delete from events where id = 'evt_append_a'`))?.code, "42501");
});

test("retention and the test data purge delete with their SET LOCAL, and the purge never deletes live", async () => {
  const ctx = await tenant();
  const result = await inRollback(sql, async (tx) => {
    await insertEvent(tx, ctx, "evt_purge_test", new Date());
    await insertEvent(tx, ctx, "evt_purge_live", new Date(), "live");
    await tx`set local marquekey.test_purge = 'on'`;
    const live = await pgFailure(tx`delete from events where id = 'evt_purge_live'`);
    return { live };
  });
  assert.equal(result.live?.code, "42501");
  const purged = await inRollback(sql, async (tx) => {
    await insertEvent(tx, ctx, "evt_purge_test", new Date());
    await tx`set local marquekey.test_purge = 'on'`;
    const deleted = await tx`delete from events where id = 'evt_purge_test'`;
    await tx`set local marquekey.test_purge = 'off'`;
    await tx`set local marquekey.retention = 'on'`;
    await insertEvent(tx, ctx, "evt_retained_live", new Date(), "live");
    const retained = await tx`delete from events where id = 'evt_retained_live'`;
    return { deleted: deleted.count, retained: retained.count };
  });
  assert.deepEqual(purged, { deleted: 1, retained: 1 });
});

test("the vendor purge deletes only rows of its vendor while the vendor is being deleted", async () => {
  const ctx = await tenant();
  const result = await inRollback(sql, async (tx) => {
    await insertEvent(tx, ctx, "evt_vendor_purge", new Date(), "live");
    await tx`select set_config('marquekey.vendor_purge', ${ctx.tenant.vendorId}, true)`;
    const active = await pgFailure(tx`delete from events where id = 'evt_vendor_purge'`);
    return { active };
  });
  assert.equal(result.active?.code, "42501");
  const deleted = await inRollback(sql, async (tx) => {
    await insertEvent(tx, ctx, "evt_vendor_purge", new Date(), "live");
    await tx`update vendors set status = 'deleting' where id = ${ctx.tenant.vendorId}`;
    await tx`select set_config('marquekey.vendor_purge', ${ctx.tenant.vendorId}, true)`;
    return (await tx`delete from events where id = 'evt_vendor_purge'`).count;
  });
  assert.equal(deleted, 1);
});

test("TRUNCATE fails on events, its DEFAULT partition and the partitions of each month", async () => {
  const ctx = await tenant();
  const result = await inRollback(sql, async (tx) => {
    await insertEvent(tx, ctx, "evt_truncate_month", new Date());
    await tx`select ensure_month_partitions('events', 0)`;
    const now = new Date();
    const month = `events_${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
    const failures = [];
    for (const table of ["events", "events_default", month]) {
      await tx`savepoint probe`;
      failures.push((await pgFailure(tx.unsafe(`truncate ${table}`)))?.code);
      await tx`rollback to savepoint probe`;
    }
    return failures;
  });
  assert.deepEqual(result, ["42501", "42501", "42501"]);
  const retained = await inRollback(sql, async (tx) => {
    await tx`set local marquekey.retention = 'on'`;
    return await pgFailure(tx`truncate events`);
  });
  assert.equal(retained, undefined);
});

test("the runtime roles cannot update, delete or truncate events, not even with the flags of the trigger", async () => {
  const ctx = await tenant();
  for (const statement of runtimeRoleStatements(null)) {
    await sql.unsafe(statement);
  }
  await insertEvent(sql, ctx, "evt_runtime_live", new Date(), "live");
  await insertEvent(sql, ctx, "evt_runtime_test", new Date());
  const attempts = [
    ["", "update events set action = action where id = 'evt_runtime_test'"],
    ["", "delete from events where id = 'evt_runtime_live'"],
    ["", "truncate events"],
    ["", "alter table events disable trigger events_append_only"],
    ["set local marquekey.retention = 'on'", "delete from events where id = 'evt_runtime_live'"],
    ["set local marquekey.retention = 'on'", "delete from events_default where id = 'evt_runtime_live'"],
    ["set local marquekey.retention = 'on'", "truncate events"],
    ["set local marquekey.test_purge = 'on'", "delete from events where id = 'evt_runtime_test'"],
    [
      `update vendors set status = 'deleting' where id = '${ctx.tenant.vendorId}'; set local marquekey.vendor_purge = '${ctx.tenant.vendorId}'`,
      "delete from events where id = 'evt_runtime_live'",
    ],
    [
      "set local marquekey.retention = 'on'",
      "select drop_month_partitions_before('events', now() + interval '10 years')",
    ],
    [
      "set local marquekey.retention = 'on'",
      "select drop_day_partitions_before('events', now() + interval '10 years')",
    ],
  ];
  const codes: string[] = [];
  for (const role of [API_ROLE, WORKER_ROLE]) {
    for (const [setup, statement] of attempts) {
      codes.push(
        await inRollback(sql, async (tx) => {
          await tx.unsafe(`set local role ${role}`);
          if (setup) {
            await tx.unsafe(setup as string);
          }
          return (await pgFailure(tx.unsafe(statement as string)))?.code ?? `passed: ${role} ${statement}`;
        }),
      );
    }
  }
  assert.deepEqual(new Set(codes), new Set(["42501"]));
});

test("a role that is not the owner cannot use the flags even with DELETE granted on a new partition", async () => {
  const ctx = await tenant();
  for (const statement of runtimeRoleStatements(null)) {
    await sql.unsafe(statement);
  }
  const code = await inRollback(sql, async (tx) => {
    await insertEvent(tx, ctx, "evt_granted_live", new Date(), "live");
    await tx.unsafe(`grant delete on events, events_default to ${API_ROLE}`);
    await tx.unsafe(`set local role ${API_ROLE}`);
    await tx`set local marquekey.retention = 'on'`;
    return (await pgFailure(tx`delete from events where id = 'evt_granted_live'`))?.code;
  });
  assert.equal(code, "42501");
});
