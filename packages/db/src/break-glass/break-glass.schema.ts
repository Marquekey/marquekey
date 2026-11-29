import { index, pgTable, text } from "drizzle-orm/pg-core";
import { createdAt, expiresAfterCreation, isOneOf, tstz } from "../columns.ts";
import { users } from "../users/users.schema.ts";

export const BREAK_GLASS_LEVELS = ["read", "admin"] as const;
export type BreakGlassLevel = (typeof BREAK_GLASS_LEVELS)[number];

export const breakGlass = pgTable(
  "break_glass",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    level: text("level", { enum: BREAK_GLASS_LEVELS }).notNull(),
    reason: text("reason").notNull(),
    expiresAt: tstz("expires_at").notNull(),
    revokedAt: tstz("revoked_at"),
    createdAt: createdAt(),
  },
  (t) => [
    isOneOf(t.level, BREAK_GLASS_LEVELS),
    expiresAfterCreation(t.expiresAt, t.createdAt),
    index("break_glass_user_id").on(t.userId),
  ],
);
