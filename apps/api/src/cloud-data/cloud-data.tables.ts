import { SECRET_COLUMNS } from "@marquekey/db";
import { vendorTables } from "@marquekey/db/tables";
import type { CapabilityLimitKey } from "@marquekey/platform/entries";
import { type SQL, sql } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import type { Capability } from "../infra/http.ts";

const TENANT_COLUMNS: ReadonlySet<string> = new Set(["vendor_id", "product_id", "mode"]);
const STRIPE_CONNECTIONS = "stripe_connections";

const PORTABLE_SECRET_COLUMNS: ReadonlySet<string> = new Set(["license_keys.key_hash"]);

export const NEVER_EXPORTED: Readonly<Record<string, string>> = {
  sessions: "session tokens of signed-in users",
  sso_auth_requests: "one-time PKCE material of sign-ins in progress",
  cli_logins: "one-time device codes of CLI logins in progress",
};

const SECRET_OR_TRUST = "trust chain and keys: the vendor imports its .mkroot and rotates the issuer";
const HOSTS = "hosts and domains are declared and verified again in the destination";
const CLOUD = "cloud account of the vendor";
const HOLDS_SECRET = "holds a secret; it is created again in the destination";
const ACCOUNT = "team, sign-ins and preferences of the destination account";
const OPERATIONAL = "operational record of the source instance";
const TOKEN = "holds a one-time token of the source instance";
const FILES = "the binary files stay in the storage of the source instance; the vendor uploads its releases again";
const AUDIT = "audit of the source instance; the destination keeps its own audit";
const DERIVED = "derived again from the colors of the brand in the destination";

export const NOT_IMPORTED: Readonly<Record<string, string>> = {
  vendor_kek: SECRET_OR_TRUST,
  roots: SECRET_OR_TRUST,
  issuer_keys: SECRET_OR_TRUST,
  issuer_certificates: SECRET_OR_TRUST,
  revocation_lists: SECRET_OR_TRUST,
  revoked_issuers: SECRET_OR_TRUST,
  product_hosts: HOSTS,
  brand_domains: HOSTS,
  brand_palette_tokens: DERIVED,
  domains: HOSTS,
  domain_certificates: HOSTS,
  stripe_connections: "Stripe is connected again in the destination",
  stripe_events: "Stripe is connected again in the destination",
  payment_providers: "the payment sources are connected again in the destination",
  provider_mappings: "the payment sources are connected again in the destination",
  provider_events: "the payment sources are connected again in the destination",
  provider_subscriptions: "the payment sources are connected again in the destination",
  vendor_plans: CLOUD,
  vendor_plan_changes: CLOUD,
  vendor_subscriptions: CLOUD,
  vendor_suspensions: CLOUD,
  support_access_grants: CLOUD,
  data_exports: CLOUD,
  data_imports: CLOUD,
  artifacts: FILES,
  artifact_files: FILES,
  artifact_downloads: FILES,
  artifact_storage: HOLDS_SECRET,
  active_license_snapshots: CLOUD,
  usage_rollup_cursors: OPERATIONAL,
  reseller_exchange: HOLDS_SECRET,
  webhooks: HOLDS_SECRET,
  webhook_deliveries: HOLDS_SECRET,
  api_keys: HOLDS_SECRET,
  dev_listen_sessions: HOLDS_SECRET,
  dev_listen_secrets: HOLDS_SECRET,
  chat_integrations: HOLDS_SECRET,
  chat_messages: HOLDS_SECRET,
  email_senders: HOLDS_SECRET,
  store_social_providers: HOLDS_SECRET,
  memberships: ACCOUNT,
  invitations: ACCOUNT,
  sessions: ACCOUNT,
  cli_logins: ACCOUNT,
  auth_policies: ACCOUNT,
  vendor_settings: ACCOUNT,
  notifications: ACCOUNT,
  notification_events: ACCOUNT,
  notification_deliveries: ACCOUNT,
  notification_preferences: ACCOUNT,
  onboarding_progress: ACCOUNT,
  first_verify_metrics: ACCOUNT,
  events: AUDIT,
  idempotency_keys: OPERATIONAL,
  request_logs: OPERATIONAL,
  setting_changes: OPERATIONAL,
  email_outbox: OPERATIONAL,
  test_data_purges: OPERATIONAL,
  simulator_runs: OPERATIONAL,
  store_sessions: TOKEN,
  store_magic_links: TOKEN,
  activation_links: TOKEN,
  payment_links: TOKEN,
  trial_claims: TOKEN,
  trial_abuse_signals: TOKEN,
  trial_requests: TOKEN,
  reseller_issuers: SECRET_OR_TRUST,
  reseller_issuer_certificates: SECRET_OR_TRUST,
  distribution_issuers: SECRET_OR_TRUST,
  distribution_issuer_certificates: SECRET_OR_TRUST,
  kms_keys: SECRET_OR_TRUST,
  reseller_members: ACCOUNT,
  sso_connections: HOLDS_SECRET,
  sso_connection_domains: HOSTS,
  sso_identities: ACCOUNT,
  sso_auth_requests: TOKEN,
  scim_tokens: TOKEN,
  scim_groups: ACCOUNT,
  scim_group_members: ACCOUNT,
  scim_group_mappings: ACCOUNT,
  scim_users: ACCOUNT,
  role_definitions: ACCOUNT,
  product_role_grants: ACCOUNT,
  audit_settings: AUDIT,
  audit_chain: AUDIT,
  audit_exports: AUDIT,
  audit_export_parts: AUDIT,
  siem_destinations: HOLDS_SECRET,
  report_runs: OPERATIONAL,
  floating_leases: OPERATIONAL,
  airgap_batches: OPERATIONAL,
};

export interface TableGate {
  capability: Capability;
  limitKey?: CapabilityLimitKey;
  inUse?: { where: SQL; isRow: (row: Readonly<Record<string, unknown>>) => boolean };
}

const METERING: TableGate = { capability: "usage.metering" };
const DISTRIBUTION_BRANDS: TableGate = { capability: "resellers.brands" };

export const GATED_TABLES: Readonly<Record<string, TableGate>> = {
  resellers: {
    capability: "resellers.issuers",
    limitKey: "resellers",
    inUse: { where: sql`status <> 'ended'`, isRow: (row) => row.status !== "ended" },
  },
  emission_reports: { capability: "resellers.reports" },
  distribution_brand_schemas: DISTRIBUTION_BRANDS,
  distribution_brands: DISTRIBUTION_BRANDS,
  distribution_brand_versions: DISTRIBUTION_BRANDS,
  distribution_brand_assets: DISTRIBUTION_BRANDS,
  environments: {
    capability: "products.environments",
    limitKey: "environments",
    inUse: { where: sql`archived_at is null`, isRow: (row) => row.archived_at == null },
  },
  relays: { capability: "activations.airgapped" },
  brand_assignments: { capability: "brands.multiple" },
  usage_meters: METERING,
  usage_periods: METERING,
  usage_reports: METERING,
  usage_daily_peaks: METERING,
  usage_invoice_items: METERING,
  usage_alert_rules: METERING,
};

interface ColumnShape {
  name: string;
  isNullable: boolean;
}

interface ForeignRef {
  table: string;
  columns: ColumnShape[];
}

export interface PortableTable {
  name: string;
  columns: ColumnShape[];
  hiddenColumns: string[];
  primaryKey: string[];
  hasMode: boolean;
  references: ForeignRef[];
}

function isHidden(table: string, column: string) {
  const key = `${table}.${column}`;
  return Object.hasOwn(SECRET_COLUMNS, key) && !PORTABLE_SECRET_COLUMNS.has(key);
}

function shapeOf(table: PgTable): PortableTable {
  const config = getTableConfig(table);
  const columns = config.columns.filter((column) => column.generated === undefined);
  const primary = config.columns.filter((column) => column.primary).map((column) => column.name);
  const compound = config.primaryKeys[0]?.columns.map((column) => column.name) ?? [];
  return {
    name: config.name,
    columns: columns
      .filter((column) => !isHidden(config.name, column.name))
      .map((column) => ({ name: column.name, isNullable: !column.notNull })),
    hiddenColumns: columns.filter((column) => isHidden(config.name, column.name)).map((column) => column.name),
    primaryKey: primary.length > 0 ? primary : compound,
    hasMode: config.columns.some((column) => column.name === "mode"),
    references: config.foreignKeys.map((key) => {
      const reference = key.reference();
      return {
        table: getTableConfig(reference.foreignTable).name,
        columns: reference.columns
          .filter((column) => !TENANT_COLUMNS.has(column.name))
          .map((column) => ({ name: column.name, isNullable: !column.notNull })),
      };
    }),
  };
}

export async function portableTables(): Promise<PortableTable[]> {
  return (await vendorTables()).map(shapeOf);
}

export function exportedTables(tables: readonly PortableTable[]): PortableTable[] {
  return tables.filter((table) => !Object.hasOwn(NEVER_EXPORTED, table.name));
}

export interface ImportPlan {
  table: PortableTable;
  nulledColumns: string[];
  stripeColumn: ColumnShape | null;
  deferredColumns: string[];
}

function isImported(name: string) {
  return name !== "vendors" && !Object.hasOwn(NOT_IMPORTED, name);
}

function planOf(table: PortableTable): ImportPlan {
  const nulled = new Set<string>();
  let stripeColumn: ColumnShape | null = null;
  for (const reference of table.references) {
    if (isImported(reference.table) || reference.table === "vendors") {
      continue;
    }
    for (const column of reference.columns) {
      if (reference.table === STRIPE_CONNECTIONS) {
        stripeColumn = column;
        continue;
      }
      if (!column.isNullable) {
        throw new Error(`${table.name}.${column.name} needs ${reference.table}, which is not imported`);
      }
      nulled.add(column.name);
    }
  }
  return { table, nulledColumns: [...nulled], stripeColumn, deferredColumns: [] };
}

export function importPlans(tables: readonly PortableTable[]): ImportPlan[] {
  const imported = new Map(
    exportedTables(tables)
      .filter((table) => isImported(table.name))
      .map((table) => [table.name, planOf(table)]),
  );
  const state = new Map<string, "visiting" | "done">();
  const ordered: ImportPlan[] = [];
  const visit = (plan: ImportPlan) => {
    state.set(plan.table.name, "visiting");
    for (const reference of plan.table.references) {
      const target = imported.get(reference.table);
      if (!target || target === plan) {
        continue;
      }
      if (state.get(reference.table) === "visiting") {
        if (reference.columns.some((column) => !column.isNullable)) {
          throw new Error(`${plan.table.name} and ${reference.table} reference each other through required columns`);
        }
        plan.deferredColumns.push(...reference.columns.map((column) => column.name));
        continue;
      }
      if (state.get(reference.table) !== "done") {
        visit(target);
      }
    }
    state.set(plan.table.name, "done");
    ordered.push(plan);
  };
  for (const plan of imported.values()) {
    if (state.get(plan.table.name) !== "done") {
      visit(plan);
    }
  }
  return ordered;
}
