import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { sql as drizzleSql } from "drizzle-orm";
import { check, integer, pgTable, primaryKey, text, unique } from "drizzle-orm/pg-core";
import type { Sql } from "postgres";
import {
  createdAt,
  encryptedCheck,
  modeCheck,
  modeColumn,
  productRef,
  sha256HexCheck,
  tenantFk,
  tenantKey,
  tstz,
  vendorRef,
} from "./columns.ts";
import { memberships } from "./members/members.schema.ts";
import type { MixedTable } from "./schema.exceptions.ts";
import type { SecretColumns } from "./secret-columns.ts";
import { createTestDatabase, inRollback, migrateForTests } from "./testing/database.ts";
import { applyStatements, ddlFor } from "./testing/ddl.ts";
import { findSchemaViolations, type SchemaViolation } from "./testing/schema-rules.ts";
import { users } from "./users/users.schema.ts";

const vendors = pgTable("vendors", { id: text("id").primaryKey() });

const products = pgTable("products", { id: text("id").primaryKey(), vendorId: vendorRef() }, (t) => [
  tenantKey(t, t.vendorId),
  tenantFk([t.vendorId], [vendors.id]),
]);

const plans = pgTable(
  "plans",
  { id: text("id").primaryKey(), vendorId: vendorRef(), productId: productRef(), mode: modeColumn() },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    unique("plans_vendor_product_id_key").on(t.vendorId, t.productId, t.id),
    modeCheck(t.mode),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
  ],
);

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let sql: Sql;

before(async () => {
  database = await createTestDatabase("schema");
  sql = database.sql;
});

after(async () => {
  await database.drop();
});

async function violationsOf(
  tables: Record<string, unknown>,
  options: { secretColumns?: SecretColumns; digestColumns?: string[]; mixedTables?: Record<string, MixedTable> } = {},
): Promise<SchemaViolation[]> {
  const statements = await ddlFor({ vendors, products, plans, ...tables });
  return await inRollback(sql, async (tx) => {
    await applyStatements(tx, statements);
    return await findSchemaViolations(tx, { secretColumns: {}, digestColumns: [], ...options });
  });
}

test("the schema built by the migrations and the pending changes follows every rule", async () => {
  const migrated = await createTestDatabase("migrated");
  try {
    await migrateForTests(migrated.url);
    assert.deepEqual(await findSchemaViolations(migrated.sql), []);
  } finally {
    await migrated.drop();
  }
});

test("the base example tables follow every rule", async () => {
  assert.deepEqual(await violationsOf({}), []);
});

test("rule 1: a business table without vendor_id fails", async () => {
  const widgets = pgTable("widgets", { id: text("id").primaryKey(), name: text("name") });
  assert.deepEqual(await violationsOf({ widgets }), [
    { rule: 1, message: "widgets has no vendor_id not null and is not an instance table" },
  ]);
});

test("rule 1: a nullable vendor_id fails outside the instance and mixed tables", async () => {
  const widgets = pgTable("widgets", { id: text("id").primaryKey(), vendorId: text("vendor_id") }, (t) => [
    tenantKey(t, t.vendorId),
    tenantFk([t.vendorId], [vendors.id]),
  ]);
  const users = pgTable("users", { id: text("id").primaryKey(), vendorId: text("vendor_id") }, (t) => [
    tenantFk([t.vendorId], [vendors.id]),
  ]);
  assert.deepEqual(await violationsOf({ widgets, users }), [
    { rule: 1, message: "widgets has no vendor_id not null and is not an instance table" },
  ]);
});

function domainCertificates(tied: boolean) {
  return pgTable(
    "domain_certificates",
    { id: text("id").primaryKey(), vendorId: text("vendor_id"), kind: text("kind").notNull() },
    (t) => [
      tenantFk([t.vendorId], [vendors.id]),
      ...(tied
        ? [check("domain_certificates_vendor", drizzleSql`(${t.vendorId} is null) = (${t.kind} = 'platform_wildcard')`)]
        : []),
    ],
  );
}

test("rule 1: a mixed table needs the check that ties when vendor_id is null", async () => {
  assert.deepEqual(await violationsOf({ domainCertificates: domainCertificates(false) }), [
    { rule: 1, message: "domain_certificates is mixed but has no vendor_id with a check that ties when it is null" },
  ]);
  assert.deepEqual(await violationsOf({ domainCertificates: domainCertificates(true) }), []);
});

test("rule 2: a foreign key between tables that share mode or product_id must include them", async () => {
  const gadgets = pgTable(
    "gadgets",
    {
      id: text("id").primaryKey(),
      vendorId: vendorRef(),
      productId: productRef(),
      mode: modeColumn(),
      planRef: text("plan_ref"),
    },
    (t) => [
      tenantKey(t, t.vendorId, t.productId, t.mode),
      modeCheck(t.mode),
      tenantFk([t.vendorId], [vendors.id]),
      tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
      tenantFk([t.vendorId, t.productId, t.planRef], [plans.vendorId, plans.productId, plans.id]),
    ],
  );
  assert.deepEqual(await violationsOf({ gadgets }), [
    { rule: 2, message: "gadgets.gadgets_plans_fk to plans leaves out mode" },
  ]);
});

function gadgetsWithNullableMode(tied: boolean) {
  return pgTable(
    "gadgets",
    {
      id: text("id").primaryKey(),
      vendorId: vendorRef(),
      productId: productRef(),
      mode: text("mode"),
      kind: text("kind").notNull(),
      planId: text("plan_id"),
    },
    (t) => [
      tenantKey(t, t.vendorId, t.productId, t.mode),
      modeCheck(t.mode),
      tenantFk([t.vendorId], [vendors.id]),
      tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
      tenantFk([t.vendorId, t.productId, t.mode, t.planId], [plans.vendorId, plans.productId, plans.mode, plans.id]),
      ...(tied ? [check("gadgets_mode_null", drizzleSql`(${t.mode} is null) = (${t.kind} = 'shared')`)] : []),
    ],
  );
}

test("rule 2: a nullable tenant column in a tenant foreign key fails without a mixed entry and its check", async () => {
  const mixedTables = { gadgets: { columns: ["mode"], reason: "example" } };
  const message = "gadgets.gadgets_plans_fk has nullable mode without a mixed entry and a check that ties it";
  assert.deepEqual(await violationsOf({ gadgets: gadgetsWithNullableMode(false) }), [{ rule: 2, message }]);
  assert.deepEqual(await violationsOf({ gadgets: gadgetsWithNullableMode(true) }), [{ rule: 2, message }]);
  assert.deepEqual(await violationsOf({ gadgets: gadgetsWithNullableMode(false) }, { mixedTables }), [
    { rule: 2, message },
  ]);
  assert.deepEqual(await violationsOf({ gadgets: gadgetsWithNullableMode(true) }, { mixedTables }), []);
});

test("rule 3: a mode column without modeCheck fails, and both modeCheck variants pass", async () => {
  const gadgets = pgTable(
    "gadgets",
    { id: text("id").primaryKey(), vendorId: vendorRef(), mode: modeColumn() },
    (t) => [tenantKey(t, t.vendorId, t.mode), tenantFk([t.vendorId], [vendors.id])],
  );
  const lookalike = pgTable(
    "lookalike",
    { id: text("id").primaryKey(), vendorId: vendorRef(), mode: modeColumn() },
    (t) => [
      tenantKey(t, t.vendorId, t.mode),
      check("lookalike_mode", drizzleSql`${t.mode} ~ '^(test|live|e_[a-z0-9-]{1,20})$' or ${t.mode} = 'prod'`),
      tenantFk([t.vendorId], [vendors.id]),
    ],
  );
  const testOnly = pgTable(
    "test_only",
    { id: text("id").primaryKey(), vendorId: vendorRef(), mode: modeColumn() },
    (t) => [
      tenantKey(t, t.vendorId, t.mode),
      modeCheck(t.mode, { liveAllowed: false }),
      tenantFk([t.vendorId], [vendors.id]),
    ],
  );
  assert.deepEqual(await violationsOf({ gadgets, lookalike, testOnly }), [
    { rule: 3, message: "gadgets.mode has no modeCheck" },
    { rule: 3, message: "lookalike.mode has no modeCheck" },
  ]);
});

test("rule 3: the test only check rejects live", async () => {
  const testOnly = pgTable(
    "test_only",
    { id: text("id").primaryKey(), vendorId: vendorRef(), mode: modeColumn() },
    (t) => [modeCheck(t.mode, { liveAllowed: false })],
  );
  const statements = await ddlFor({ testOnly });
  const error = await inRollback(sql, async (tx) => {
    await applyStatements(tx, statements);
    await tx`insert into test_only (id, vendor_id, mode) values ('a', 'ven_a', 'test')`;
    return await tx`insert into test_only (id, vendor_id, mode) values ('b', 'ven_a', 'live')`.then(
      () => undefined,
      (caught: unknown) => caught as { constraint_name: string },
    );
  });
  assert.equal(error?.constraint_name, "test_only_mode");
});

function secretTable(withChecks: boolean) {
  return pgTable(
    "gadgets",
    {
      id: text("id").primaryKey(),
      vendorId: vendorRef(),
      tokenHash: text("token_hash"),
      keyEnc: text("key_enc"),
      clientSecret: text("client_secret"),
    },
    (t) => [
      tenantKey(t, t.vendorId),
      tenantFk([t.vendorId], [vendors.id]),
      ...(withChecks ? [sha256HexCheck(t.tokenHash), encryptedCheck(t.keyEnc)] : []),
    ],
  );
}

const SECRETS: SecretColumns = { "gadgets.token_hash": "hash", "gadgets.key_enc": "encrypted" };

test("rule 4: a column ending in _enc, _hash or _secret outside SECRET_COLUMNS fails", async () => {
  assert.deepEqual(await violationsOf({ gadgets: secretTable(true) }, { secretColumns: SECRETS }), [
    { rule: 4, message: "gadgets.client_secret is not in SECRET_COLUMNS or DIGEST_COLUMNS" },
  ]);
});

test("rule 4: an entry of SECRET_COLUMNS that does not exist fails", async () => {
  const secretColumns: SecretColumns = {
    ...SECRETS,
    "gadgets.client_secret": "hash",
    "gadgets.other_enc": "encrypted",
  };
  assert.deepEqual(await violationsOf({ gadgets: secretTable(true) }, { secretColumns }), [
    { rule: 4, message: "gadgets.client_secret has no sha256HexCheck" },
    { rule: 4, message: "gadgets.other_enc is in SECRET_COLUMNS but does not exist" },
  ]);
});

test("rule 4: a registered secret column without its format check fails", async () => {
  const secretColumns: SecretColumns = { ...SECRETS, "gadgets.client_secret": "encrypted" };
  assert.deepEqual(await violationsOf({ gadgets: secretTable(false) }, { secretColumns }), [
    { rule: 4, message: "gadgets.client_secret has no encryptedCheck" },
    { rule: 4, message: "gadgets.key_enc has no encryptedCheck" },
    { rule: 4, message: "gadgets.token_hash has no sha256HexCheck" },
  ]);
});

test("rule 4: a digest column registered in DIGEST_COLUMNS needs its sha256HexCheck and is not a secret", async () => {
  const checked = pgTable(
    "gadgets",
    { id: text("id").primaryKey(), vendorId: vendorRef(), termsHash: text("terms_hash").notNull() },
    (t) => [tenantKey(t, t.vendorId), tenantFk([t.vendorId], [vendors.id]), sha256HexCheck(t.termsHash)],
  );
  const unchecked = pgTable(
    "gadgets",
    { id: text("id").primaryKey(), vendorId: vendorRef(), termsHash: text("terms_hash").notNull() },
    (t) => [tenantKey(t, t.vendorId), tenantFk([t.vendorId], [vendors.id])],
  );
  const digestColumns = ["gadgets.terms_hash"];
  assert.deepEqual(await violationsOf({ gadgets: checked }, { digestColumns }), []);
  assert.deepEqual(await violationsOf({ gadgets: unchecked }, { digestColumns }), [
    { rule: 4, message: "gadgets.terms_hash has no sha256HexCheck" },
  ]);
  assert.deepEqual(await violationsOf({ gadgets: checked }), [
    { rule: 4, message: "gadgets.terms_hash is not in SECRET_COLUMNS or DIGEST_COLUMNS" },
  ]);
});

test("rule 5: activations with a column outside the closed list fails", async () => {
  const activations = pgTable(
    "activations",
    {
      id: text("id").primaryKey(),
      vendorId: vendorRef(),
      productId: productRef(),
      mode: modeColumn(),
      epoch: integer("epoch").notNull(),
      customerEmail: text("customer_email"),
    },
    (t) => [
      tenantKey(t, t.vendorId, t.productId, t.mode),
      modeCheck(t.mode),
      tenantFk([t.vendorId], [vendors.id]),
      tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    ],
  );
  assert.deepEqual(await violationsOf({ activations }), [
    { rule: 5, message: "activations.customer_email is outside the closed list of spec 01, 6.4" },
  ]);
});

test("rule 6: events, usage_reports and request_logs must be partitioned", async () => {
  const events = pgTable("events", { id: text("id").primaryKey(), vendorId: vendorRef() }, (t) => [
    tenantKey(t, t.vendorId),
    tenantFk([t.vendorId], [vendors.id]),
  ]);
  assert.deepEqual(await violationsOf({ events }), [{ rule: 6, message: "events must be partitioned" }]);
});

test("rule 6: a table with id and tenant columns without its tenant key fails", async () => {
  const gadgets = pgTable(
    "gadgets",
    { id: text("id").primaryKey(), vendorId: vendorRef(), mode: modeColumn() },
    (t) => [
      unique("gadgets_vendor_id_key").on(t.vendorId, t.id),
      modeCheck(t.mode),
      tenantFk([t.vendorId], [vendors.id]),
    ],
  );
  assert.deepEqual(await violationsOf({ gadgets }), [
    { rule: 6, message: "gadgets has no tenant key unique on (vendor_id, mode, id)" },
  ]);
});

test("rule 7: an <x>_id column without its tenant foreign key fails, unless it is an exception", async () => {
  const gadgets = pgTable(
    "gadgets",
    {
      id: text("id").primaryKey(),
      vendorId: vendorRef(),
      productId: productRef(),
      mode: modeColumn(),
      planId: text("plan_id"),
      stripeCustomerId: text("stripe_customer_id"),
    },
    (t) => [
      tenantKey(t, t.vendorId, t.productId, t.mode),
      modeCheck(t.mode),
      tenantFk([t.vendorId], [vendors.id]),
      tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    ],
  );
  assert.deepEqual(await violationsOf({ gadgets }), [
    { rule: 7, message: "gadgets.plan_id has no foreign key (plan_id, vendor_id, product_id, mode) to plans" },
  ]);
});

test("rule 7: a user_id or <x>_by of a tenant table points to the membership, and a users foreign key is not enough", async () => {
  const gadgets = pgTable(
    "gadgets",
    {
      id: text("id").primaryKey(),
      vendorId: vendorRef(),
      userId: text("user_id")
        .notNull()
        .references(() => users.id),
      approvedBy: text("approved_by").notNull(),
    },
    (t) => [
      tenantKey(t, t.vendorId),
      tenantFk([t.vendorId], [vendors.id]),
      tenantFk([t.vendorId, t.approvedBy], [memberships.vendorId, memberships.userId]),
    ],
  );
  assert.deepEqual(await violationsOf({ users, memberships, gadgets }), [
    { rule: 7, message: "gadgets.user_id has no foreign key (vendor_id, user_id) to memberships" },
  ]);
});

test("rule 7: an <x>_id column without a target table or an exception fails", async () => {
  const gadgets = pgTable(
    "gadgets",
    { id: text("id").primaryKey(), vendorId: vendorRef(), parentLicenseId: text("parent_license_id") },
    (t) => [tenantKey(t, t.vendorId), tenantFk([t.vendorId], [vendors.id])],
  );
  assert.deepEqual(await violationsOf({ gadgets }), [
    { rule: 7, message: "gadgets.parent_license_id has no target table and is not in schema.exceptions.ts" },
  ]);
});

test("rule 7: a foreign key to the id alone does not cover the shared tenant columns", async () => {
  const gadgets = pgTable(
    "gadgets",
    { id: text("id").primaryKey(), vendorId: vendorRef(), productId: productRef() },
    (t) => [
      tenantKey(t, t.vendorId, t.productId),
      tenantFk([t.vendorId], [vendors.id]),
      tenantFk([t.productId], [products.id]),
    ],
  );
  assert.deepEqual(await violationsOf({ gadgets }), [
    { rule: 2, message: "gadgets.gadgets_products_fk to products leaves out vendor_id" },
    { rule: 7, message: "gadgets.product_id has no foreign key (product_id, vendor_id) to products" },
  ]);
});

test("tenantFk takes a name for a second foreign key to the same table", async () => {
  const gadgets = pgTable(
    "gadgets",
    {
      id: text("id").primaryKey(),
      vendorId: vendorRef(),
      productId: productRef(),
      mode: modeColumn(),
      planId: text("plan_id").notNull(),
      fallbackPlanRef: text("fallback_plan_ref"),
    },
    (t) => [
      tenantKey(t, t.vendorId, t.productId, t.mode),
      modeCheck(t.mode),
      tenantFk([t.vendorId], [vendors.id]),
      tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
      tenantFk([t.vendorId, t.productId, t.mode, t.planId], [plans.vendorId, plans.productId, plans.mode, plans.id]),
      tenantFk(
        [t.vendorId, t.productId, t.mode, t.fallbackPlanRef],
        [plans.vendorId, plans.productId, plans.mode, plans.id],
        "gadgets_fallback_plans_fk",
      ),
    ],
  );
  const statements = await ddlFor({ vendors, products, plans, gadgets });
  const result = await inRollback(sql, async (tx) => {
    await applyStatements(tx, statements);
    const names = await tx`select conname::text as name from pg_constraint
      where conrelid = 'gadgets'::regclass and contype = 'f' and confrelid = 'plans'::regclass order by conname`;
    return {
      names: names.map((row) => row.name),
      violations: await findSchemaViolations(tx, { secretColumns: {}, digestColumns: [] }),
    };
  });
  assert.deepEqual(result, { names: ["gadgets_fallback_plans_fk", "gadgets_plans_fk"], violations: [] });
});

const partitionedEvents = pgTable(
  "events",
  { id: text("id").notNull(), vendorId: vendorRef(), action: text("action").notNull(), createdAt: createdAt() },
  (t) => [primaryKey({ name: "events_pk", columns: [t.id, t.createdAt] }), tenantFk([t.vendorId], [vendors.id])],
);

const EXAMPLE_PARTITION_FUNCTION = `
create function example_ensure_month_partition(parent text, month date) returns void language plpgsql as $$
declare
  child text := format('%s_%s', parent, to_char(month, 'YYYYMM'));
  lower_bound timestamptz := date_trunc('month', month);
  upper_bound timestamptz := date_trunc('month', month) + interval '1 month';
begin
  if to_regclass(child) is not null then
    return;
  end if;
  execute format('alter table %I detach partition %I', parent, parent || '_default');
  execute format('create table %I partition of %I for values from (%L) to (%L)', child, parent, lower_bound, upper_bound);
  execute format(
    'with moved as (delete from %I where created_at >= %L and created_at < %L returning *) insert into %I select * from moved',
    parent || '_default', lower_bound, upper_bound, parent);
  execute format('alter table %I attach partition %I default', parent, parent || '_default');
end $$`;

async function partitionedEventsSql(): Promise<string[]> {
  const statements = await ddlFor({ vendors, events: partitionedEvents });
  return [
    ...statements.map((statement) =>
      statement.startsWith('CREATE TABLE "events"')
        ? statement.replace(/;\s*$/, "").concat(' PARTITION BY RANGE ("created_at");')
        : statement,
    ),
    "create table events_default partition of events default",
  ];
}

test("rule 6: a partitioned events table passes without tenant key and its ids are exempt from rule 7", async () => {
  const statements = await partitionedEventsSql();
  const violations = await inRollback(sql, async (tx) => {
    await applyStatements(tx, [...statements, "alter table events add column license_id text"]);
    return await findSchemaViolations(tx, { secretColumns: {}, digestColumns: [] });
  });
  assert.deepEqual(violations, []);
});

test("a row without the partition of its month lands in DEFAULT and maintenance moves it to the new partition", async () => {
  const statements = await partitionedEventsSql();
  const result = await inRollback(sql, async (tx) => {
    await applyStatements(tx, [...statements, EXAMPLE_PARTITION_FUNCTION]);
    await tx`insert into vendors (id) values ('ven_a')`;
    await tx`insert into events (id, vendor_id, action, created_at) values
      ('evt_1', 'ven_a', 'thing.created', '2026-03-15T10:00:00Z'),
      ('evt_2', 'ven_a', 'thing.created', '2026-04-02T10:00:00Z')`;
    const before = await tx`select tableoid::regclass::text as partition, id from events order by id`;
    await tx`select example_ensure_month_partition('events', '2026-03-01')`;
    await tx`select example_ensure_month_partition('events', '2026-03-01')`;
    await tx`insert into events (id, vendor_id, action, created_at) values
      ('evt_3', 'ven_a', 'thing.created', '2026-03-20T10:00:00Z')`;
    const after = await tx`select tableoid::regclass::text as partition, id from events order by id`;
    return { before: [...before], after: [...after] };
  });
  assert.deepEqual(result.before, [
    { partition: "events_default", id: "evt_1" },
    { partition: "events_default", id: "evt_2" },
  ]);
  assert.deepEqual(result.after, [
    { partition: "events_202603", id: "evt_1" },
    { partition: "events_default", id: "evt_2" },
    { partition: "events_202603", id: "evt_3" },
  ]);
});

test("tstz columns keep the time zone", async () => {
  const stamps = pgTable("stamps", { id: text("id").primaryKey(), at: tstz("at").notNull() });
  const [statement] = await ddlFor({ stamps });
  assert.match(statement ?? "", /"at" timestamp with time zone NOT NULL/);
});
