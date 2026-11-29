import type { Db, Tx } from "@marquekey/db";
import { productMetadataSchemas } from "@marquekey/db/catalog";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, desc, eq, max } from "drizzle-orm";
import type { BaseDeps, Principal } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { canonicalJson } from "../infra/json.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { ownedProduct } from "../infra/products.ts";
import { readSettings } from "../infra/settings.ts";
import { parseMetadataSchema } from "./catalog.metadata-schema.ts";
import {
  assertCatalogEditable,
  limitReached,
  recordCatalogChange,
  type SchemaRow,
  schemaView,
} from "./catalog.service.ts";

const SCHEMAS_ORDER: Keyset = {
  sort: productMetadataSchemas.version,
  id: productMetadataSchemas.id,
  direction: "desc",
};

export async function listMetadataSchemas(
  deps: BaseDeps,
  principal: Principal,
  productId: string,
  request: PageRequest,
) {
  await ownedProduct(deps.db, principal, productId);
  const window = await pageWindow(deps.db, request, "msch_");
  const rows = await deps.db
    .select()
    .from(productMetadataSchemas)
    .where(
      and(
        eq(productMetadataSchemas.vendorId, principal.vendorId),
        eq(productMetadataSchemas.productId, productId),
        afterPosition(window, SCHEMAS_ORDER),
      ),
    )
    .orderBy(...orderOf(SCHEMAS_ORDER))
    .limit(window.limit + 1);
  return toPage(rows, window, (row) => ({ key: String(row.version), id: row.id }), schemaView);
}

function invalidSchema() {
  return new AppError(
    "invalid_request",
    defineMessage("schema: use only types, enum, minimum, maximum, maxLength, items, required and properties"),
    {},
    { setting: "schema" },
  );
}

export async function latestSchema(db: Db | Tx, vendorId: string, productId: string) {
  const [row] = await db
    .select()
    .from(productMetadataSchemas)
    .where(and(eq(productMetadataSchemas.vendorId, vendorId), eq(productMetadataSchemas.productId, productId)))
    .orderBy(desc(productMetadataSchemas.version))
    .limit(1);
  return row ?? null;
}

export async function saveSchema(
  tx: Tx,
  principal: Principal,
  productId: string,
  schema: unknown,
  now: Date,
  importedVersion?: number,
) {
  const settings = await readSettings(tx, [
    "catalog.maxMetadataSchemaBytes",
    "catalog.maxMetadataSchemaVersions",
    "catalog.metadataMaxDepth",
    "catalog.metadataMaxEnum",
    "catalog.metadataMaxProperties",
    "catalog.metadataMaxTextLength",
  ]);
  const parsed = parseMetadataSchema(schema, {
    depth: settings["catalog.metadataMaxDepth"],
    enumValues: settings["catalog.metadataMaxEnum"],
    properties: settings["catalog.metadataMaxProperties"],
    text: settings["catalog.metadataMaxTextLength"],
  });
  if (!parsed) {
    throw invalidSchema();
  }
  const canonical = canonicalJson(parsed);
  if (Buffer.byteLength(canonical) > settings["catalog.maxMetadataSchemaBytes"]) {
    throw new AppError(
      "payload_too_large",
      defineMessage("schema: at most {bytes} bytes"),
      { bytes: settings["catalog.maxMetadataSchemaBytes"] },
      { setting: "schema", bytes: settings["catalog.maxMetadataSchemaBytes"] },
    );
  }
  const latest = await latestSchema(tx, principal.vendorId, productId);
  const isSettled =
    latest &&
    (importedVersion === undefined ? canonicalJson(latest.schema) === canonical : importedVersion <= latest.version);
  if (isSettled) {
    return { row: latest, created: false };
  }
  const [counted] = await tx
    .select({ total: max(productMetadataSchemas.version) })
    .from(productMetadataSchemas)
    .where(
      and(eq(productMetadataSchemas.vendorId, principal.vendorId), eq(productMetadataSchemas.productId, productId)),
    );
  const version = importedVersion ?? (counted?.total ?? 0) + 1;
  if (importedVersion === undefined && version > settings["catalog.maxMetadataSchemaVersions"]) {
    throw limitReached("schemas", settings["catalog.maxMetadataSchemaVersions"]);
  }
  const [row] = await tx
    .insert(productMetadataSchemas)
    .values({
      id: newId("msch_", now),
      vendorId: principal.vendorId,
      productId,
      version,
      schema: JSON.parse(canonical) as Record<string, unknown>,
      createdAt: now,
    })
    .returning();
  await recordCatalogChange(tx, principal, productId, now, { entity: "metadata_schema", version, change: "created" });
  return { row: row as SchemaRow, created: true };
}

export async function createMetadataSchema(deps: BaseDeps, principal: Principal, productId: string, schema: unknown) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    await ownedProduct(tx, principal, productId, "update");
    await assertCatalogEditable(tx, principal.vendorId, productId);
    return schemaView((await saveSchema(tx, principal, productId, schema, now)).row);
  });
}
