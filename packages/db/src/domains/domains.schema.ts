import { index, pgTable, text, unique } from "drizzle-orm/pg-core";
import { createdAt, matches, tenantFk, tenantKey, tstz, vendorRef } from "../columns.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const HOSTNAME_PATTERN = "^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$";

export const domains = pgTable(
  "domains",
  {
    id: text("id").primaryKey(),
    vendorId: vendorRef(),
    hostname: text("hostname").notNull(),
    verificationToken: text("verification_token").notNull().unique("domains_verification_token_key"),
    verifiedAt: tstz("verified_at"),
    lastCheckedAt: tstz("last_checked_at"),
    createdAt: createdAt(),
  },
  (t) => [
    tenantKey(t, t.vendorId),
    tenantFk([t.vendorId], [vendors.id]),
    unique("domains_vendor_id_hostname").on(t.vendorId, t.hostname),
    index("domains_hostname").on(t.hostname),
    matches(t.hostname, HOSTNAME_PATTERN),
  ],
);
