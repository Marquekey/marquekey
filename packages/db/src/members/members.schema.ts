import { ROLES } from "@marquekey/platform/roles";
import { boolean, index, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import { createdAt, isOneOf, tenantFk, tenantKey, vendorRef } from "../columns.ts";
import { users } from "../users/users.schema.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const memberships = pgTable(
  "memberships",
  {
    id: text("id").notNull(),
    vendorId: vendorRef(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role", { enum: ROLES }).notNull(),
    isVendorCreator: boolean("is_vendor_creator").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "memberships_pk", columns: [t.vendorId, t.userId] }),
    tenantKey(t, t.vendorId),
    tenantFk([t.vendorId], [vendors.id]),
    isOneOf(t.role, ROLES),
    index("memberships_user_id").on(t.userId),
  ],
);
