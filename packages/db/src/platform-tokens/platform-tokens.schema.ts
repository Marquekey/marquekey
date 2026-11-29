import { index, pgTable, text } from "drizzle-orm/pg-core";
import { createdAt, expiresAfterCreation, sha256Hex, sha256HexCheck, tstz } from "../columns.ts";
import { users } from "../users/users.schema.ts";

export const platformTokens = pgTable(
  "platform_tokens",
  {
    id: text("id").primaryKey(),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    tokenHash: sha256Hex("token_hash").notNull().unique("platform_tokens_token_hash_key"),
    tokenPrefix: text("token_prefix").notNull(),
    expiresAt: tstz("expires_at").notNull(),
    lastUsedAt: tstz("last_used_at"),
    revokedAt: tstz("revoked_at"),
    createdAt: createdAt(),
  },
  (t) => [
    sha256HexCheck(t.tokenHash),
    expiresAfterCreation(t.expiresAt, t.createdAt),
    index("platform_tokens_created_by").on(t.createdBy),
  ],
);
