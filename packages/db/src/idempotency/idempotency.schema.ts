import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import {
  bothOrNeither,
  createdAt,
  encrypted,
  encryptedCheck,
  modeCheck,
  modeColumn,
  sha256Hex,
  sha256HexCheck,
  tenantFk,
  vendorRef,
} from "../columns.ts";
import { vendors } from "../vendors/vendors.schema.ts";

export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    vendorId: vendorRef(),
    mode: modeColumn(),
    credential: text("credential").notNull(),
    key: text("key").notNull(),
    requestHash: sha256Hex("request_hash").notNull(),
    response: encrypted("response"),
    statusCode: integer("status_code"),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: "idempotency_keys_pk", columns: [t.vendorId, t.mode, t.credential, t.key] }),
    tenantFk([t.vendorId], [vendors.id]),
    modeCheck(t.mode),
    sha256HexCheck(t.requestHash),
    encryptedCheck(t.response),
    bothOrNeither(t.response, t.statusCode),
    check("idempotency_keys_status_code_range", sql`${t.statusCode} between 200 and 299`),
    index("idempotency_keys_created_at").on(t.createdAt),
  ],
);
