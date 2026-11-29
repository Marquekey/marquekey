import { boolean, integer, pgTable, text } from "drizzle-orm/pg-core";
import { authSealed, authSealedCheck, encrypted, encryptedCheck, tstz } from "../columns.ts";
import { users } from "../users/users.schema.ts";

export const twoFactors = pgTable(
  "two_factors",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .unique("two_factors_user_id_key")
      .references(() => users.id, { onDelete: "cascade" }),
    secret: authSealed("secret").notNull(),
    backupCodes: encrypted("backup_codes").notNull(),
    verified: boolean("verified").notNull().default(false),
    failedVerificationCount: integer("failed_verification_count").notNull().default(0),
    lockedUntil: tstz("locked_until"),
    lastTotpStep: integer("last_totp_step"),
  },
  (t) => [authSealedCheck(t.secret), encryptedCheck(t.backupCodes)],
);
