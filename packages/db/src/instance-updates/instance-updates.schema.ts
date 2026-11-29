import {
  INSTANCE_UPDATE_FAILURE_CODES,
  INSTANCE_UPDATE_MESSAGE_LIMIT,
  INSTANCE_UPDATE_WARNINGS,
} from "@marquekey/platform/instance-updates/instance-updates.codes";
import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAt, isOneOf, tstz } from "../columns.ts";
import { users } from "../users/users.schema.ts";

export const INSTANCE_UPDATE_SOURCES = ["panel", "console", "rollback"] as const;
export type InstanceUpdateSource = (typeof INSTANCE_UPDATE_SOURCES)[number];

export const INSTANCE_UPDATE_STATUSES = ["pending", "running", "succeeded", "rolled_back", "failed"] as const;
export type InstanceUpdateStatus = (typeof INSTANCE_UPDATE_STATUSES)[number];

export const INSTANCE_UPDATE_STEPS = ["pulling", "backing_up", "migrating", "started", "rolling_back"] as const;
export type InstanceUpdateStep = (typeof INSTANCE_UPDATE_STEPS)[number];

export {
  INSTANCE_UPDATE_FAILURE_CODES,
  INSTANCE_UPDATE_MESSAGE_LIMIT,
  INSTANCE_UPDATE_WARNINGS,
} from "@marquekey/platform/instance-updates/instance-updates.codes";

export const instanceUpdates = pgTable(
  "instance_updates",
  {
    id: text("id").primaryKey(),
    fromVersion: text("from_version").notNull(),
    toVersion: text("to_version").notNull(),
    source: text("source", { enum: INSTANCE_UPDATE_SOURCES }).notNull(),
    status: text("status", { enum: INSTANCE_UPDATE_STATUSES }).notNull(),
    step: text("step", { enum: INSTANCE_UPDATE_STEPS }),
    requestedBy: text("requested_by").references(() => users.id, { onDelete: "set null" }),
    consoleKey: text("console_key"),
    failureCode: text("failure_code", { enum: INSTANCE_UPDATE_FAILURE_CODES }),
    failureMessage: text("failure_message"),
    warnings: text("warnings", { enum: INSTANCE_UPDATE_WARNINGS }).array().notNull().default(sql`'{}'::text[]`),
    createdAt: createdAt(),
    startedAt: tstz("started_at"),
    finishedAt: tstz("finished_at"),
    statusUpdatedAt: tstz("status_updated_at"),
  },
  (t) => [
    uniqueIndex("instance_updates_one_open").on(sql`(true)`).where(sql`${t.status} in ('pending', 'running')`),
    uniqueIndex("instance_updates_console_key").on(t.consoleKey),
    index("instance_updates_created_at").on(t.createdAt),
    isOneOf(t.source, INSTANCE_UPDATE_SOURCES),
    isOneOf(t.status, INSTANCE_UPDATE_STATUSES),
    isOneOf(t.step, INSTANCE_UPDATE_STEPS),
    isOneOf(t.failureCode, INSTANCE_UPDATE_FAILURE_CODES),
    check(
      "instance_updates_warnings_known",
      sql`${t.warnings} <@ array[${sql.raw(INSTANCE_UPDATE_WARNINGS.map((warning) => `'${warning}'`).join(", "))}]::text[]`,
    ),
    check(
      "instance_updates_failure_message_length",
      sql`char_length(${t.failureMessage}) <= ${sql.raw(String(INSTANCE_UPDATE_MESSAGE_LIMIT))}`,
    ),
  ],
);

export const instanceUpdateState = pgTable(
  "instance_update_state",
  {
    id: boolean("id").primaryKey().default(true),
    checkedAt: tstz("checked_at"),
    available: jsonb("available"),
    highestVerified: text("highest_verified"),
    failedChecks: integer("failed_checks").notNull().default(0),
    hostUnit: jsonb("host_unit"),
  },
  (t) => [check("instance_update_state_single_row", sql`${t.id}`)],
);
