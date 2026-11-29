import { pgTable, text } from "drizzle-orm/pg-core";
import { encrypted, encryptedCheck, isOneOf, updatedAt } from "../columns.ts";

export const SOCIAL_PROVIDERS = ["github", "google"] as const;
export type SocialProvider = (typeof SOCIAL_PROVIDERS)[number];

export const socialProviders = pgTable(
  "social_providers",
  {
    provider: text("provider", { enum: SOCIAL_PROVIDERS }).primaryKey(),
    clientId: text("client_id").notNull(),
    clientSecretEnc: encrypted("client_secret_enc").notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [isOneOf(t.provider, SOCIAL_PROVIDERS), encryptedCheck(t.clientSecretEnc)],
);
