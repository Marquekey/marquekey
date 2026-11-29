import { SIMULATOR_SCENARIOS, SIMULATOR_STATUSES } from "@marquekey/platform/simulator/simulator.contract";
import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import {
  createdAt,
  encrypted,
  encryptedCheck,
  isOneOf,
  modeCheck,
  modeColumn,
  productRef,
  resellerRef,
  tenantFk,
  tenantKey,
  tstz,
  vendorRef,
} from "../columns.ts";
import { licenses } from "../licenses/licenses.schema.ts";
import { productModes, products } from "../products/products.schema.ts";
import { resellers } from "../resellers/resellers.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export type SimulatorSummaryRow = {
  accepted: number;
  rejected: number;
  errors: Record<string, number>;
  states: Record<string, number>;
  rounds: number;
  calls: number;
  latencyMs: { p50: number; p95: number; max: number };
  deactivated: number;
  usageKey: string | null;
  failure: string | null;
};

export const simulatorRuns = pgTable(
  "simulator_runs",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    productId: productRef(),
    mode: modeColumn(),
    resellerId: resellerRef(),
    licenseId: text("license_id").notNull(),
    actorId: text("actor_id").notNull(),
    scenario: text("scenario", { enum: SIMULATOR_SCENARIOS }).notNull(),
    instances: integer("instances").notNull(),
    minutes: integer("minutes").notNull(),
    usageProfile: text("usage_profile").notNull(),
    status: text("status", { enum: SIMULATOR_STATUSES }).notNull(),
    licenseKeyEnc: encrypted("license_key_enc"),
    activationIds: text("activation_ids").array().notNull().default(sql`'{}'`),
    summary: jsonb("summary").$type<SimulatorSummaryRow>(),
    cancelRequestedAt: tstz("cancel_requested_at"),
    createdAt: createdAt(),
    startedAt: tstz("started_at"),
    endedAt: tstz("ended_at"),
  },
  (t) => [
    tenantKey(t, t.vendorId, t.productId, t.mode),
    modeCheck(t.mode, { liveAllowed: false }),
    tenantFk([t.vendorId], [vendors.id]),
    tenantFk([t.vendorId, t.productId], [products.vendorId, products.id]),
    tenantFk([t.vendorId, t.productId, t.mode], [productModes.vendorId, productModes.productId, productModes.mode]),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.licenseId],
      [licenses.vendorId, licenses.productId, licenses.mode, licenses.id],
    ),
    tenantFk(
      [t.vendorId, t.productId, t.mode, t.resellerId],
      [resellers.vendorId, resellers.productId, resellers.mode, resellers.id],
    ),
    isOneOf(t.status, SIMULATOR_STATUSES),
    isOneOf(t.scenario, SIMULATOR_SCENARIOS),
    check("simulator_runs_counts", sql`${t.instances} >= 1 and ${t.minutes} >= 1`),
    check("simulator_runs_key_while_open", sql`${t.licenseKeyEnc} is null or ${t.status} in ('queued', 'running')`),
    encryptedCheck(t.licenseKeyEnc),
    uniqueIndex("simulator_runs_one_open").on(t.vendorId).where(sql`${t.status} in ('queued', 'running')`),
    index("simulator_runs_queue").on(t.status, t.createdAt),
    index("simulator_runs_vendor").on(t.vendorId, t.mode, t.createdAt),
  ],
);
