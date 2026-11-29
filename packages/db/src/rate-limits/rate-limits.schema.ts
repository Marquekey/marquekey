import { integer, pgTable, text } from "drizzle-orm/pg-core";
import { tstz } from "../columns.ts";

export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  windowStart: tstz("window_start").notNull(),
  count: integer("count").notNull(),
  lockedUntil: tstz("locked_until"),
});
