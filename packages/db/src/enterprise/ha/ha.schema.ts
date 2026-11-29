import { sql } from "drizzle-orm";
import { check, pgTable, text } from "drizzle-orm/pg-core";
import { tstz } from "../../columns.ts";

export const HA_NODE_ROLES = ["api", "worker"] as const;
export type HaNodeRole = (typeof HA_NODE_ROLES)[number];

export const haNodes = pgTable(
  "ha_nodes",
  {
    id: text("id").primaryKey(),
    hostname: text("hostname").notNull(),
    version: text("version").notNull(),
    roles: text("roles").array().$type<HaNodeRole[]>().notNull(),
    startedAt: tstz("started_at").notNull(),
    lastSeenAt: tstz("last_seen_at").notNull(),
  },
  (t) => [
    check(
      "ha_nodes_roles_known",
      sql`cardinality(${t.roles}) > 0 and ${t.roles} <@ array[${sql.raw(HA_NODE_ROLES.map((role) => `'${role}'`).join(", "))}]::text[]`,
    ),
  ],
);
