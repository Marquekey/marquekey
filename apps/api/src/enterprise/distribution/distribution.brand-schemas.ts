import { distributionBrandSchemas } from "@marquekey/db/enterprise/distribution";
import { defineMessage } from "@marquekey/i18n";
import { and, desc, eq, lt } from "drizzle-orm";
import { recordForPrincipal } from "../../audit/audit.service.ts";
import type { Deps, Principal, Tx } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import { ownedProduct } from "../../infra/products.ts";
import { readSettings, readVendorSettings } from "../../infra/settings.ts";
import type { Db } from "../../trust/trust.service.ts";
import { assertAssetSlots, assertBrandSchema } from "./distribution.brand-schema.ts";
import { AssetSlots } from "./distribution.schemas.ts";

type SchemaRow = typeof distributionBrandSchemas.$inferSelect;

export function schemaView(row: SchemaRow) {
  return {
    productId: row.productId,
    version: row.version,
    schema: row.schema,
    assetSlots: AssetSlots.parse(row.assetSlots),
    createdAt: row.createdAt.toISOString(),
  };
}

function ofProduct(vendorId: string, productId: string) {
  return and(eq(distributionBrandSchemas.vendorId, vendorId), eq(distributionBrandSchemas.productId, productId));
}

export async function pageSize(db: Db, requested: number | undefined) {
  const settings = await readSettings(db, ["pagination.defaultLimit", "pagination.maxLimit"]);
  return Math.min(requested ?? settings["pagination.defaultLimit"], settings["pagination.maxLimit"]);
}

export async function latestSchema(db: Db, vendorId: string, productId: string) {
  const [row] = await db
    .select()
    .from(distributionBrandSchemas)
    .where(ofProduct(vendorId, productId))
    .orderBy(desc(distributionBrandSchemas.version))
    .limit(1);
  if (!row) {
    throw new AppError("distribution_schema_missing", defineMessage("this product has no brand schema yet"));
  }
  return row;
}

export async function createBrandSchema(
  deps: Deps,
  principal: Principal,
  input: { productId: string; schema: Record<string, unknown>; assetSlots: AssetSlots },
) {
  const settings = await readVendorSettings(deps.db, principal.vendorId, ["distribution.schemaMaxBytes"]);
  const max = settings["distribution.schemaMaxBytes"];
  if (Buffer.byteLength(JSON.stringify(input.schema)) > max) {
    throw new AppError("distribution_schema_invalid", defineMessage("the brand schema is over {max} bytes"), { max });
  }
  assertBrandSchema(input.schema);
  assertAssetSlots(input.assetSlots);
  return deps.db.transaction(async (tx: Tx) => {
    await ownedProduct(tx, principal, input.productId, "update");
    const [last] = await tx
      .select({ version: distributionBrandSchemas.version })
      .from(distributionBrandSchemas)
      .where(ofProduct(principal.vendorId, input.productId))
      .orderBy(desc(distributionBrandSchemas.version))
      .limit(1);
    const now = deps.now();
    const version = (last?.version ?? 0) + 1;
    const [row] = await tx
      .insert(distributionBrandSchemas)
      .values({
        vendorId: principal.vendorId,
        productId: input.productId,
        version,
        schema: input.schema,
        assetSlots: input.assetSlots,
        createdAt: now,
      })
      .returning();
    await recordForPrincipal(tx, principal, {
      action: "distribution.schema_created",
      vendorId: principal.vendorId,
      productId: input.productId,
      mode: principal.mode,
      at: now,
      data: { version },
    });
    return schemaView(row as SchemaRow);
  });
}

export async function listBrandSchemas(
  deps: Deps,
  principal: Principal,
  query: { productId: string; before?: number | undefined; limit?: number | undefined },
) {
  await ownedProduct(deps.db, principal, query.productId);
  const limit = await pageSize(deps.db, query.limit);
  const rows = await deps.db
    .select()
    .from(distributionBrandSchemas)
    .where(
      and(
        ofProduct(principal.vendorId, query.productId),
        query.before === undefined ? undefined : lt(distributionBrandSchemas.version, query.before),
      ),
    )
    .orderBy(desc(distributionBrandSchemas.version))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return { data: page.map(schemaView), nextBefore: rows.length > limit ? (page.at(-1)?.version ?? null) : null };
}
