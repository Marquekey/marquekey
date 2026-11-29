import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import { isOneOf, tenantFk, tstz, updatedAt, vendorRef } from "../columns.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const SETTING_SCOPES = ["instance", "vendor"] as const;
export type SettingScope = (typeof SETTING_SCOPES)[number];

export const instanceSettings = pgTable("instance_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<unknown>().notNull(),
  updatedAt: updatedAt(),
});

export const vendorSettings = pgTable(
  "vendor_settings",
  {
    vendorId: vendorRef(),
    key: text("key").notNull(),
    value: jsonb("value").$type<unknown>().notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ name: "vendor_settings_pk", columns: [t.vendorId, t.key] }),
    tenantFk([t.vendorId], [vendors.id]),
  ],
);

export const settingChanges = pgTable(
  "setting_changes",
  {
    id: text("id").primaryKey(),
    scope: text("scope", { enum: SETTING_SCOPES }).notNull(),
    vendorId: text("vendor_id"),
    key: text("key").notNull(),
    old: jsonb("old").$type<unknown>(),
    new: jsonb("new").$type<unknown>().notNull(),
    actor: text("actor").notNull(),
    at: tstz("at").notNull(),
  },
  (t) => [
    tenantFk([t.vendorId], [vendors.id]),
    isOneOf(t.scope, SETTING_SCOPES),
    check("setting_changes_vendor_scope", sql`(${t.scope} = 'vendor') = (${t.vendorId} is not null)`),
    index("setting_changes_vendor_id_at").on(t.vendorId, t.at),
  ],
);
