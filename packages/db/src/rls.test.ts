import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql as drizzleSql, eq } from "drizzle-orm";
import postgres, { type Sql } from "postgres";
import { createDb } from "./index.ts";
import { products } from "./products/products.schema.ts";
import {
  API_ROLE,
  enableRowLevelSecurity,
  MAINTENANCE_FUNCTIONS,
  RLS_EXEMPT_TABLES,
  RLS_POLICY,
  RLS_TABLES,
  runtimeRoleStatements,
  VENDOR_LOOKUP_FUNCTIONS,
  vendorScopedDb,
  WORKER_ROLE,
} from "./rls.ts";
import { INSTANCE_TABLES, MIXED_TABLES } from "./schema.exceptions.ts";
import { createTestDatabase, migrateForTests } from "./testing/database.ts";
import { createFixtureContext, fixtureId, seededRandom, type Tenant } from "./testing/fixtures.ts";
import { makeProduct } from "./testing/products.factory.ts";
import { makeVendor } from "./testing/vendors.factory.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let tenantTables: string[] = [];
const tenantOf = (seed: string): Tenant => {
  const random = seededRandom(seed);
  return { vendorId: fixtureId(random, "ven_"), productId: fixtureId(random, "prod_"), mode: "test", resellerId: null };
};
const vendorA = tenantOf("rls:a");
const vendorB = tenantOf("rls:b");
const roleClients: Sql[] = [];

function asRole(role: string): Sql {
  const client = postgres(database.url, { max: 1, onnotice: () => {}, connection: { role } as never });
  roleClients.push(client);
  return client;
}

beforeAll(async () => {
  database = await createTestDatabase("rls");
  await migrateForTests(database.url);
  tenantTables = (
    await database.sql<{ table: string }[]>`
      select c.table_name as table from information_schema.columns c
      join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
      where c.table_schema = 'public' and c.column_name = 'vendor_id' and t.table_type = 'BASE TABLE'
        and not exists (select from pg_inherits i where i.inhrelid = (quote_ident(c.table_name))::regclass)`
  ).map((row) => row.table);
  for (const statement of runtimeRoleStatements(null)) {
    await database.sql.unsafe(statement);
  }
  await enableRowLevelSecurity(database.sql);
  for (const tenant of [vendorA, vendorB]) {
    const ctx = createFixtureContext(database.sql, { seed: `rls:${tenant.vendorId}`, tenant });
    await makeVendor(ctx);
    await makeProduct(ctx);
  }
}, 120_000);

afterAll(async () => {
  await Promise.allSettled(roleClients.map((client) => client.end({ timeout: 5 })));
  await database?.drop();
});

test("every table with vendor_id is either under row level security or exempt with its reason", () => {
  const listed = [...RLS_TABLES, ...Object.keys(RLS_EXEMPT_TABLES)];
  expect(new Set(listed).size).toBe(listed.length);
  expect([...tenantTables].sort()).toEqual([...listed].sort());
  for (const table of RLS_TABLES) {
    expect(INSTANCE_TABLES[table]).toBeUndefined();
    expect(MIXED_TABLES[table]).toBeUndefined();
  }
  for (const table of Object.keys(MIXED_TABLES)) {
    expect(RLS_EXEMPT_TABLES[table]).toBeDefined();
  }
});

test("the migration creates the vendor_isolation policy on exactly the tables of RLS_TABLES", async () => {
  const policies = await database.sql<{ table: string; using: string; check: string }[]>`
    select tablename as table, qual as using, with_check as check from pg_policies
    where schemaname = 'public' and policyname = ${RLS_POLICY}`;
  expect(policies.map((policy) => policy.table).sort()).toEqual([...RLS_TABLES].sort());
  for (const policy of policies) {
    expect(policy.using).toBe("(vendor_id = current_setting('app.vendor_id'::text, true))");
    expect(policy.check).toBe(policy.using);
  }
});

test("the partition maintenance functions run as their owner and only the worker may call them", async () => {
  const functions = await database.sql<{ name: string; definer: boolean; worker: boolean; api: boolean }[]>`
    select p.proname as name, p.prosecdef as definer,
      has_function_privilege(${WORKER_ROLE}, p.oid, 'execute') as worker,
      has_function_privilege(${API_ROLE}, p.oid, 'execute') as api
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = any(${[...MAINTENANCE_FUNCTIONS]})`;
  expect(new Set(functions.map((fn) => fn.name))).toEqual(new Set(MAINTENANCE_FUNCTIONS));
  for (const fn of functions) {
    expect(fn).toMatchObject({ definer: true, worker: true, api: false });
  }
});

test("the partition maintenance functions and partition_key_column look in pg_temp last", async () => {
  const functions = await database.sql<{ name: string; config: string[] | null }[]>`
    select p.proname as name, p.proconfig as config
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = any(${[...MAINTENANCE_FUNCTIONS, "partition_key_column"]})`;
  expect(new Set(functions.map((fn) => fn.name))).toEqual(new Set([...MAINTENANCE_FUNCTIONS, "partition_key_column"]));
  for (const fn of functions) {
    expect({ name: fn.name, config: fn.config }).toEqual({
      name: fn.name,
      config: ["search_path=public, pg_temp"],
    });
  }
});

test("a temporary pg_inherits of the worker does not steer what drop_day_partitions_before drops", async () => {
  const worker = asRole(WORKER_ROLE);
  await worker`create temp table pg_inherits (inhrelid oid, inhparent oid)`;
  await worker`create temp table request_logs_20000101 (id int)`;
  await worker`insert into pg_temp.pg_inherits values ('pg_temp.request_logs_20000101'::regclass, 'request_logs'::regclass)`;
  await worker`select drop_day_partitions_before('request_logs', now())`;
  const [kept] = await worker<{ table: string | null }[]>`
    select to_regclass('pg_temp.request_logs_20000101')::text as table`;
  expect(kept?.table).not.toBeNull();
});

test("the vendor lookups run as their owner, only marquekey_api may call them and they return only the vendor", async () => {
  const functions = await database.sql<{ name: string; definer: boolean; api: boolean; worker: boolean }[]>`
    select p.proname as name, p.prosecdef as definer,
      has_function_privilege(${API_ROLE}, p.oid, 'execute') as api,
      has_function_privilege(${WORKER_ROLE}, p.oid, 'execute') as worker
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = any(${[...VENDOR_LOOKUP_FUNCTIONS]})`;
  expect(new Set(functions.map((fn) => fn.name))).toEqual(new Set(VENDOR_LOOKUP_FUNCTIONS));
  for (const fn of functions) {
    expect(fn).toMatchObject({ definer: true, api: true, worker: false });
  }
  const api = asRole(API_ROLE);
  const [found] = await api<{ vendor: string | null; missing: string | null }[]>`
    select product_vendor_id(${vendorB.productId}) as vendor, product_vendor_id('prod_missing') as missing`;
  expect(found).toEqual({ vendor: vendorB.vendorId, missing: null });
});

test("a query without a vendor filter sees zero rows with marquekey_api and only its vendor's rows once set", async () => {
  const api = asRole(API_ROLE);
  expect(await api`select id from products`).toHaveLength(0);
  const scoped = await api.begin(async (tx) => {
    await tx`select set_config('app.vendor_id', ${vendorA.vendorId}, true)`;
    return tx<{ id: string }[]>`select id from products`;
  });
  expect(scoped.map((row) => row.id)).toEqual([vendorA.productId]);
  expect(await api`select id from products`).toHaveLength(0);
});

test("marquekey_api can neither write a row of another vendor nor change one", async () => {
  const api = asRole(API_ROLE);
  const outcome = await api
    .begin(async (tx) => {
      await tx`select set_config('app.vendor_id', ${vendorA.vendorId}, true)`;
      const updated = await tx`update products set name = 'taken' where id = ${vendorB.productId}`;
      expect(updated.count).toBe(0);
      await tx`insert into products (id, vendor_id, slug, name, default_locale)
        values ('prod_01RLS0000000000000000000ZZ', ${vendorB.vendorId}, 'stolen', 'Stolen', 'en')`;
    })
    .then(
      () => "inserted",
      (error: { code?: string }) => error.code,
    );
  expect(outcome).toBe("42501");
  const [row] = await database.sql<{ name: string }[]>`select name from products where id = ${vendorB.productId}`;
  expect(row?.name).not.toBe("taken");
});

test("a vendor scoped db binds its vendor to every query and transaction, nested ones included", async () => {
  const pool = createDb(database.url, { max: 2, role: API_ROLE });
  try {
    const scoped = vendorScopedDb(pool.db, vendorA.vendorId);
    expect((await scoped.select({ id: products.id }).from(products)).map((row) => row.id)).toEqual([vendorA.productId]);
    expect(await pool.db.select({ id: products.id }).from(products)).toEqual([]);
    const counted = await scoped.execute<{ count: number }>(drizzleSql`select count(*)::int as count from products`);
    expect(counted[0]?.count).toBe(1);
    const nested = await scoped.transaction(async (tx) => {
      await tx.update(products).set({ name: "Renamed" }).where(eq(products.id, vendorA.productId));
      return tx.transaction((inner) => inner.select({ id: products.id, name: products.name }).from(products));
    });
    expect(nested).toEqual([{ id: vendorA.productId, name: "Renamed" }]);
    const isolated = await scoped.transaction(
      (tx) =>
        tx.execute<{ level: string; count: number }>(
          drizzleSql`select current_setting('transaction_isolation') as level, (select count(*)::int from products) as count`,
        ),
      { isolationLevel: "repeatable read" },
    );
    expect(isolated[0]).toEqual({ level: "repeatable read", count: 1 });
    const other = vendorScopedDb(pool.db, vendorB.vendorId);
    const changed = await other
      .update(products)
      .set({ name: "Taken" })
      .where(eq(products.id, vendorA.productId))
      .returning({ id: products.id });
    expect(changed).toEqual([]);
  } finally {
    await pool.close();
  }
});

test("marquekey_worker reads every vendor and the table owner is not limited", async () => {
  const worker = asRole(WORKER_ROLE);
  const rows = await worker<{ id: string }[]>`select id from products order by id`;
  expect(rows.map((row) => row.id).sort()).toEqual([vendorA.productId, vendorB.productId].sort());
  expect(await database.sql`select id from products`).toHaveLength(2);
});

test("enabling row level security is idempotent and activates a table added to the list", async () => {
  await database.sql.unsafe(
    "create table rls_extra (id text primary key, vendor_id text not null); alter table rls_extra owner to current_user",
  );
  await enableRowLevelSecurity(database.sql);
  await enableRowLevelSecurity(database.sql, [...RLS_TABLES, "rls_extra"]);
  const enabled = await database.sql<{ name: string }[]>`
    select relname as name from pg_class
    where relrowsecurity and relnamespace = 'public'::regnamespace and relkind in ('r', 'p')`;
  expect(enabled.map((row) => row.name).sort()).toEqual([...RLS_TABLES, "rls_extra"].sort());
  await database.sql.unsafe("drop table rls_extra");
});

test("the role statements are idempotent and grant the runtime roles to the login of the API", async () => {
  const login = `mk_rls_login_${database.name.slice(-16, -5)}`;
  await database.sql.unsafe(`create role ${login} login`);
  try {
    for (const statement of [...runtimeRoleStatements(login), ...runtimeRoleStatements(login)]) {
      await database.sql.unsafe(statement);
    }
    const roles = await database.sql<{ name: string; bypass: boolean; login: boolean; member: boolean }[]>`
      select rolname as name, rolbypassrls as bypass, rolcanlogin as login,
        pg_has_role(${login}, oid, 'member') as member
      from pg_roles where rolname in (${API_ROLE}, ${WORKER_ROLE}) order by rolname`;
    expect([...roles]).toEqual([
      { name: API_ROLE, bypass: false, login: false, member: true },
      { name: WORKER_ROLE, bypass: true, login: false, member: true },
    ]);
    const [grants] = await database.sql<{ api: boolean; worker: boolean }[]>`
      select has_table_privilege(${API_ROLE}, 'licenses', 'select, insert, update, delete') as api,
        has_table_privilege(${WORKER_ROLE}, 'licenses', 'select, insert, update, delete') as worker`;
    expect(grants).toEqual({ api: true, worker: true });
  } finally {
    await database.sql.unsafe(`drop owned by ${login}; drop role ${login}`);
  }
});

test("a table created after the seed is granted to the runtime roles by the default privileges", async () => {
  await database.sql.unsafe("create table rls_later (id text primary key)");
  const [grants] = await database.sql<{ api: boolean; worker: boolean }[]>`
    select has_table_privilege(${API_ROLE}, 'rls_later', 'select, insert') as api,
      has_table_privilege(${WORKER_ROLE}, 'rls_later', 'select, insert') as worker`;
  await database.sql.unsafe("drop table rls_later");
  expect(grants).toEqual({ api: true, worker: true });
});
