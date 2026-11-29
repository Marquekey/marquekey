import { drizzle } from "drizzle-orm/postgres-js";
import type { Sql, TransactionSql } from "postgres";
import type { Db } from "./index.ts";

export const API_ROLE = "marquekey_api";
export const WORKER_ROLE = "marquekey_worker";
export const VENDOR_SETTING = "app.vendor_id";
export const RLS_POLICY = "vendor_isolation";

export const RLS_TABLES: readonly string[] = [
  "products",
  "product_modes",
  "product_features",
  "product_limits",
  "product_metadata_schemas",
  "plans",
  "plan_entitlements",
  "plan_store_terms",
  "prices",
  "addons",
  "support_levels",
  "customers",
  "contacts",
  "licenses",
  "license_documents",
  "license_overrides",
  "license_commercial",
  "license_bulk_operations",
  "offline_requests",
  "activations",
  "webhooks",
  "webhook_deliveries",
  "orders",
  "subscriptions",
  "store_customers",
  "store_magic_links",
  "store_settings",
  "store_plans",
  "stripe_customers",
  "stripe_cancellations",
  "provider_mappings",
  "provider_subscriptions",
  "trials",
  "trial_claims",
  "trial_abuse_signals",
  "trial_requests",
  "sales_contacts",
  "portal_offline_uploads",
  "brands",
  "brand_assets",
  "brand_palette_tokens",
  "artifacts",
  "artifact_files",
  "artifact_storage",
  "artifact_downloads",
  "resellers",
  "usage_reports",
  "usage_daily_peaks",
  "usage_meters",
  "usage_alert_rules",
  "usage_periods",
  "usage_invoice_items",
  "reseller_issuers",
  "reseller_issuer_certificates",
  "distribution_issuers",
  "distribution_issuer_certificates",
  "distribution_brand_schemas",
  "distribution_brands",
  "distribution_brand_versions",
  "distribution_brand_assets",
  "emission_reports",
  "environments",
  "floating_leases",
  "relays",
  "airgap_batches",
  "role_definitions",
  "product_role_grants",
  "sso_identities",
  "scim_users",
  "scim_groups",
  "scim_group_members",
  "scim_group_mappings",
  "audit_settings",
  "audit_chain",
  "audit_exports",
  "audit_export_parts",
  "siem_destinations",
  "report_runs",
  "brand_assignments",
  "kms_keys",
];

const BY_HASH = "looked up by a hash or a token before the vendor is known";
const BY_HOST = "looked up by host before the vendor is known";
const MIXED = "mixed table (postgres.md 1.2)";
const ACCOUNT = "vendor account, team or configuration, outside the closed list of postgres.md 1.6";
const TRUST = "trust chain of a product, outside the closed list of postgres.md 1.6";
const CLOUD = "cloud account of the vendor, read by the operator (spec 05)";
const SIGN_IN = "read at sign-in before the vendor is known";

export const RLS_EXEMPT_TABLES: Readonly<Record<string, string>> = {
  api_keys: BY_HASH,
  license_keys: BY_HASH,
  store_sessions: BY_HASH,
  activation_links: BY_HASH,
  payment_links: BY_HASH,
  invitations: BY_HASH,
  scim_tokens: BY_HASH,
  sso_connections: SIGN_IN,
  sso_connection_domains: SIGN_IN,
  sso_auth_requests: SIGN_IN,
  reseller_members: SIGN_IN,
  product_hosts: BY_HOST,
  brand_domains: BY_HOST,
  stripe_connections: "looked up by the account of the Connect webhook before the vendor is known",
  stripe_events: "deduplication of the Stripe webhooks, written while the connection is resolved",
  payment_providers: "looked up by the id of its webhook URL before the vendor is known",
  provider_events: "deduplication of the provider webhooks, written while the provider is resolved",
  sessions: MIXED,
  cli_logins: MIXED,
  setting_changes: MIXED,
  email_outbox: MIXED,
  domain_certificates: MIXED,
  events: MIXED,
  onboarding_progress: MIXED,
  request_logs: MIXED,
  memberships: ACCOUNT,
  auth_policies: ACCOUNT,
  vendor_settings: ACCOUNT,
  domains: ACCOUNT,
  email_senders: ACCOUNT,
  email_templates: ACCOUNT,
  text_overrides: ACCOUNT,
  store_social_providers: ACCOUNT,
  chat_integrations: ACCOUNT,
  chat_messages: ACCOUNT,
  notifications: ACCOUNT,
  notification_events: ACCOUNT,
  notification_deliveries: ACCOUNT,
  notification_preferences: ACCOUNT,
  idempotency_keys: ACCOUNT,
  dev_listen_sessions: ACCOUNT,
  dev_listen_secrets: ACCOUNT,
  simulator_runs: ACCOUNT,
  test_data_purges: ACCOUNT,
  first_verify_metrics: ACCOUNT,
  vendor_kek: "data key of the vendor, opened by SecretBox for the vendor it is given",
  reseller_exchange: TRUST,
  roots: TRUST,
  issuer_keys: TRUST,
  issuer_certificates: TRUST,
  revocation_lists: TRUST,
  revoked_issuers: TRUST,
  active_license_snapshots: "aggregates of the operator console (spec 05, 6.2)",
  vendor_plans: CLOUD,
  vendor_plan_changes: CLOUD,
  vendor_subscriptions: CLOUD,
  vendor_suspensions: CLOUD,
  support_access_grants: CLOUD,
  data_exports: CLOUD,
  data_imports: CLOUD,
  usage_rollup_cursors: "cursor of the usage rollup job, read and written only by marquekey_worker",
};

export const MAINTENANCE_FUNCTIONS: readonly string[] = [
  "copy_truncate_triggers",
  "ensure_month_partitions",
  "ensure_month_partitions_at",
  "drop_month_partitions_before",
  "ensure_day_partitions",
  "drop_day_partitions_before",
];

export const VENDOR_LOOKUP_FUNCTIONS: readonly string[] = [
  "license_vendor_id",
  "product_vendor_id",
  "reseller_exchange_vendor_id",
];

const ident = (name: string) => `"${name.replaceAll('"', '""')}"`;
const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;

const ENABLE_LOCK_TIMEOUT = "5s";

export async function enableRowLevelSecurity(sql: Sql, tables: readonly string[] = RLS_TABLES): Promise<void> {
  const found = await sql<{ name: string; enabled: boolean }[]>`
    select c.relname as name, c.relrowsecurity as enabled from pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and c.relname = any(${[...tables]})`;
  const missing = tables.filter((table) => !found.some((row) => row.name === table));
  if (missing.length > 0) {
    throw new Error(`row level security needs the tables ${missing.join(", ")}`);
  }
  const pending = found.filter((row) => !row.enabled);
  if (pending.length === 0) {
    return;
  }
  await sql.begin(async (tx) => {
    await tx.unsafe(`set local lock_timeout = '${ENABLE_LOCK_TIMEOUT}'`);
    for (const { name } of pending) {
      await tx.unsafe(`alter table ${ident(name)} enable row level security`);
    }
  });
}

export const EVENTS_REVOKE = `do $$ declare part regclass; begin
  if (select count(*) from pg_roles where rolname in (${literal(API_ROLE)}, ${literal(WORKER_ROLE)})) < 2 then
    return;
  end if;
  for part in select 'public.events'::regclass union all
    select i.inhrelid::regclass from pg_inherits i where i.inhparent = 'public.events'::regclass
  loop
    execute format('revoke update, delete, truncate on %s from ${ident(API_ROLE)}, ${ident(WORKER_ROLE)}', part);
  end loop;
end $$`;

function createRole(role: string, attributes: string): string {
  return `do $$ begin
  if not exists (select from pg_roles where rolname = ${literal(role)}) then
    create role ${ident(role)} ${attributes};
  end if;
exception when duplicate_object or unique_violation then null;
end $$`;
}

export function runtimeRoleStatements(runtimeLogin: string | null): string[] {
  const both = `${ident(API_ROLE)}, ${ident(WORKER_ROLE)}`;
  const statements = [
    createRole(API_ROLE, "nologin nobypassrls"),
    createRole(WORKER_ROLE, "nologin bypassrls"),
    `grant usage on schema public to ${both}`,
    `grant usage on schema drizzle to ${both}`,
    `grant select on all tables in schema drizzle to ${both}`,
    `grant select, insert, update, delete on all tables in schema public to ${both}`,
    `grant usage, select, update on all sequences in schema public to ${both}`,
    `alter default privileges in schema public grant select, insert, update, delete on tables to ${both}`,
    `alter default privileges in schema public grant usage, select, update on sequences to ${both}`,
    EVENTS_REVOKE,
    `do $$ declare fn regprocedure; begin
  for fn in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = any (array[${MAINTENANCE_FUNCTIONS.map(literal).join(", ")}])
  loop
    execute format('grant execute on function %s to ${WORKER_ROLE}', fn);
  end loop;
end $$`,
    `do $$ declare fn regprocedure; begin
  for fn in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = any (array[${VENDOR_LOOKUP_FUNCTIONS.map(literal).join(", ")}])
  loop
    execute format('grant execute on function %s to ${API_ROLE}', fn);
  end loop;
end $$`,
  ];
  if (runtimeLogin !== null) {
    statements.push(`grant ${both} to ${ident(runtimeLogin)}`);
  }
  return statements;
}

const VENDOR_ID_PATTERN = /^[A-Za-z0-9_]+$/;

function vendorClient(client: Sql, vendorId: string): Sql {
  const begin = <T>(work: (tx: TransactionSql) => Promise<T>) =>
    client.begin(async (tx) => {
      if (!VENDOR_ID_PATTERN.test(vendorId)) {
        throw new Error("a vendor id has only letters, digits and underscores");
      }
      await tx.unsafe(`set local ${VENDOR_SETTING} = '${vendorId}'`);
      return work(tx);
    }) as Promise<T>;
  const unsafe = (query: string, params?: unknown[]) => {
    const run = (values: boolean) =>
      begin(async (tx) => {
        const pending = tx.unsafe(query, params as never[]);
        return values ? await pending.values() : await pending;
      });
    return {
      values: () => run(true),
      // biome-ignore lint/suspicious/noThenProperty: drizzle awaits unsafe() or calls values() on it, so the query runs only once it knows which
      then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
        run(false).then(resolve, reject),
    };
  };
  return { options: client.options, begin, unsafe } as unknown as Sql;
}

export function vendorScopedDb(db: Db, vendorId: string): Db {
  return drizzle(vendorClient((db as Db & { $client: Sql }).$client, vendorId));
}
