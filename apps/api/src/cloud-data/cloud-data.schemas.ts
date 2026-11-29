import { z } from "@hono/zod-openapi";
import { DATA_EXPORT_STATUSES, DATA_IMPORT_SOURCES, DATA_IMPORT_STATUSES, DATA_SCOPES } from "@marquekey/db/cloud-data";
import { EXAMPLE_RECIPIENT } from "../instance-backups/instance-backups.age.ts";
import { IDENTITY, PASSPHRASE, RECIPIENT } from "./cloud-data.service.ts";

export const DataExport = z
  .object({
    id: z.string(),
    status: z.enum(DATA_EXPORT_STATUSES),
    scope: z.enum(DATA_SCOPES),
    sha256: z.string().nullable(),
    expiresAt: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("DataExport");

export const DataImport = z
  .object({
    id: z.string(),
    source: z.enum(DATA_IMPORT_SOURCES),
    scope: z.enum(DATA_SCOPES),
    status: z.enum(DATA_IMPORT_STATUSES),
    report: z.record(z.string(), z.unknown()),
    createdAt: z.string(),
  })
  .openapi("DataImport");

export const ExportInput = z
  .strictObject({
    scope: z.enum(DATA_SCOPES).default("both"),
    passphrase: PASSPHRASE.optional(),
    recipient: RECIPIENT.optional(),
  })
  .openapi("DataExportInput", { example: { scope: "both", recipient: EXAMPLE_RECIPIENT } });

export const OpeningKeyInput = z
  .strictObject({ passphrase: PASSPHRASE.optional(), identity: IDENTITY.optional() })
  .openapi("DataImportKey", { example: { passphrase: "correct horse battery staple" } });

export const ImportUpload = z
  .strictObject({
    file: z.instanceof(File).openapi({ type: "string", format: "binary" }).optional(),
    source: z.enum(["marquekey", "csv", "keygen"]),
    scope: z.enum(DATA_SCOPES).default("both"),
    passphrase: PASSPHRASE.optional(),
    identity: IDENTITY.optional(),
    productId: z.string().min(1).max(100).optional(),
    keygenUrl: z.string().max(300).optional(),
    keygenAccount: z.string().min(1).max(200).optional(),
    keygenToken: z.string().min(1).max(500).optional(),
  })
  .openapi("DataImportUpload");

export const Move = z
  .object({
    status: z.string(),
    url: z.string().nullable(),
    movedAt: z.string().nullable(),
    hasChangedSource: z.boolean(),
    pendingActivations: z.number().int(),
    finalExport: DataExport.nullable(),
  })
  .openapi("VendorMove");

export const MoveInput = z
  .strictObject({
    url: z.string().min(1).max(300),
    passphrase: PASSPHRASE.optional(),
    recipient: RECIPIENT.optional(),
  })
  .openapi("VendorMoveInput", {
    example: { url: "https://licenses.marquekey.com", recipient: EXAMPLE_RECIPIENT },
  });
