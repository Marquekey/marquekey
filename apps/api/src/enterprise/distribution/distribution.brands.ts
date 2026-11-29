import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  distributionBrandAssets,
  type distributionBrandSchemas,
  distributionBrands,
  distributionBrandVersions,
} from "@marquekey/db/enterprise/distribution";
import { resellers } from "@marquekey/db/resellers";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { testOrLive } from "@marquekey/platform/modes";
import { assertBrandEncodes, type BrandAsset } from "@marquekey/root-signing";
import { and, desc, eq, inArray, lt, or } from "drizzle-orm";
import { recordForPrincipal } from "../../audit/audit.service.ts";
import { CONTENT_TYPES } from "../../brand/brand.assets.ts";
import { type Deps, type Principal, scopeOf, type TenantScope, type Tx } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../../infra/pagination.ts";
import { ownedProduct } from "../../infra/products.ts";
import { readVendorSettings } from "../../infra/settings.ts";
import { type Db, eventOf } from "../../trust/trust.service.ts";
import {
  type AssetLimits,
  assertBrandMatches,
  assertRequiredSlots,
  checkSlotAsset,
  invalidAsset,
} from "./distribution.brand-schema.ts";
import { latestSchema, pageSize } from "./distribution.brand-schemas.ts";
import { type AssetSlot, AssetSlots, type AssetUploads } from "./distribution.schemas.ts";

export type BrandRow = typeof distributionBrands.$inferSelect;
export type VersionRow = typeof distributionBrandVersions.$inferSelect;

type SchemaRow = typeof distributionBrandSchemas.$inferSelect;

interface PreparedAsset {
  slot: AssetSlot;
  sha256: string;
  contentType: string;
  bytes: Buffer;
}

interface Content {
  schemaVersion: number;
  brand: Record<string, unknown>;
  assets: Record<string, string>;
}

const BRANDS_ORDER: Keyset = { sort: distributionBrands.createdAt, id: distributionBrands.id, direction: "desc" };

function brandNotFound() {
  return new AppError("not_found", defineMessage("distribution brand not found"));
}

function visibleBrands(principal: Principal) {
  const ids = principal.productIds;
  return and(
    eq(distributionBrands.vendorId, principal.vendorId),
    eq(distributionBrands.mode, principal.mode),
    ids ? inArray(distributionBrands.productId, [...ids]) : undefined,
  );
}

export async function ownedBrand(db: Db, principal: Principal, id: string, lock?: "update") {
  const query = db
    .select()
    .from(distributionBrands)
    .where(and(visibleBrands(principal), eq(distributionBrands.id, id)));
  const [row] = lock ? await query.for(lock) : await query;
  if (!row) {
    throw brandNotFound();
  }
  return row;
}

export async function versionOf(db: Db, brand: BrandRow, version: number) {
  const [row] = await db
    .select()
    .from(distributionBrandVersions)
    .where(
      and(eq(distributionBrandVersions.distributionBrandId, brand.id), eq(distributionBrandVersions.version, version)),
    );
  if (!row) {
    throw new AppError("not_found", defineMessage("brand version not found"));
  }
  return row;
}

export function versionView(row: VersionRow) {
  return {
    brandId: row.distributionBrandId,
    version: row.version,
    schemaVersion: row.schemaVersion,
    brand: row.brand,
    assets: row.assets,
    isSigned: row.token !== null,
    signedAt: row.signedAt?.toISOString() ?? null,
    exp: row.exp?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function brandView(row: BrandRow, current: VersionRow) {
  return {
    id: row.id,
    productId: row.productId,
    mode: row.mode,
    resellerId: row.resellerId,
    name: row.name,
    currentVersion: row.currentVersion,
    createdAt: row.createdAt.toISOString(),
    current: versionView(current),
  };
}

async function assetLimits(db: Db, vendorId: string): Promise<AssetLimits> {
  const settings = await readVendorSettings(db, vendorId, [
    "distribution.brandAssetMaxBytes",
    "distribution.fontMaxBytes",
  ]);
  return { imageBytes: settings["distribution.brandAssetMaxBytes"], fontBytes: settings["distribution.fontMaxBytes"] };
}

function decodedAsset(slot: string, data: string) {
  const bytes = Buffer.from(data, "base64");
  if (bytes.toString("base64") !== data) {
    throw invalidAsset("encoding", slot);
  }
  return bytes;
}

async function prepareAssets(db: Db, vendorId: string, slots: AssetSlots, uploads: AssetUploads) {
  const limits = await assetLimits(db, vendorId);
  const prepared: PreparedAsset[] = [];
  for (const [slot, upload] of Object.entries(uploads) as [AssetSlot, { data: string } | null][]) {
    if (upload === null) {
      continue;
    }
    const bytes = decodedAsset(slot, upload.data);
    const { contentType } = checkSlotAsset(slots, slot, bytes, limits);
    prepared.push({ slot, contentType, bytes, sha256: createHash("sha256").update(bytes).digest("hex") });
  }
  return prepared;
}

function assertEncodes(scope: TenantScope, brandId: string, version: number, content: Content) {
  try {
    assertBrandEncodes({
      product: scope.productId,
      mode: testOrLive(scope.mode),
      sub: brandId,
      ver: version,
      brand: content.brand,
      assets: Object.entries(content.assets).map(([slot, sha256]) => ({ kind: slot, path: `${slot}.png`, sha256 })),
    });
  } catch {
    throw new AppError(
      "brand_schema_invalid",
      defineMessage("{path} does not match the brand schema"),
      { path: "/" },
      { path: "/", problems: [{ path: "/", keyword: "document" }] },
    );
  }
}

function mergedAssets(current: Record<string, string>, uploads: AssetUploads, prepared: readonly PreparedAsset[]) {
  const assets = { ...current };
  for (const [slot, upload] of Object.entries(uploads)) {
    if (upload === null) {
      delete assets[slot];
    }
  }
  for (const asset of prepared) {
    assets[asset.slot] = asset.sha256;
  }
  return assets;
}

async function validated(
  db: Db,
  brand: Record<string, unknown>,
  schema: SchemaRow,
  uploads: AssetUploads,
  current: Record<string, string>,
) {
  assertBrandMatches(schema.schema, brand);
  const slots = AssetSlots.parse(schema.assetSlots);
  const prepared = await prepareAssets(db, schema.vendorId, slots, uploads);
  const assets = mergedAssets(current, uploads, prepared);
  assertRequiredSlots(slots, assets);
  return { prepared, content: { schemaVersion: schema.version, brand, assets } };
}

async function insertVersion(
  deps: Deps,
  tx: Tx,
  row: BrandRow,
  version: number,
  input: { content: Content; prepared: readonly PreparedAsset[] },
) {
  const now = deps.now();
  const scope = scopeOf(row);
  if (input.prepared.length > 0) {
    await tx
      .insert(distributionBrandAssets)
      .values(
        input.prepared.map(({ sha256, contentType, bytes }) => ({
          ...scope,
          distributionBrandId: row.id,
          sha256,
          contentType,
          bytes,
          size: bytes.length,
          createdAt: now,
        })),
      )
      .onConflictDoNothing();
  }
  const [created] = await tx
    .insert(distributionBrandVersions)
    .values({ ...scope, distributionBrandId: row.id, version, ...input.content, createdAt: now })
    .returning();
  return created as VersionRow;
}

async function assertReseller(tx: Tx, scope: TenantScope, resellerId: string) {
  const [row] = await tx
    .select({ id: resellers.id })
    .from(resellers)
    .where(
      and(
        eq(resellers.vendorId, scope.vendorId),
        eq(resellers.productId, scope.productId),
        eq(resellers.mode, scope.mode),
        eq(resellers.id, resellerId),
      ),
    );
  if (!row) {
    throw new AppError("not_found", defineMessage("reseller not found"));
  }
}

export async function createDistributionBrand(
  deps: Deps,
  principal: Principal,
  input: {
    productId: string;
    resellerId: string | null;
    name: string;
    brand: Record<string, unknown>;
    assets: AssetUploads;
  },
) {
  await ownedProduct(deps.db, principal, input.productId);
  const scope = scopeOf({ vendorId: principal.vendorId, productId: input.productId, mode: principal.mode });
  const schema = await latestSchema(deps.db, principal.vendorId, input.productId);
  const now = deps.now();
  const id = newId("dbr_", now);
  const { prepared, content } = await validated(deps.db, input.brand, schema, input.assets, {});
  assertEncodes(scope, id, 1, content);
  return deps.db.transaction(async (tx) => {
    if (input.resellerId !== null) {
      await assertReseller(tx, scope, input.resellerId);
    }
    const [row] = await tx
      .insert(distributionBrands)
      .values({ ...scope, id, resellerId: input.resellerId, name: input.name, currentVersion: 1, createdAt: now })
      .returning();
    const brand = row as BrandRow;
    const version = await insertVersion(deps, tx, brand, 1, { content, prepared });
    await recordForPrincipal(tx, principal, {
      action: "distribution.brand_created",
      ...eventOf(scope, now),
      data: { brandId: id, version: 1 },
    });
    return brandView(brand, version);
  });
}

export async function updateDistributionBrand(
  deps: Deps,
  principal: Principal,
  id: string,
  input: { name?: string | undefined; brand?: Record<string, unknown> | undefined; assets?: AssetUploads | undefined },
) {
  const before = await ownedBrand(deps.db, principal, id);
  const hasContent = input.brand !== undefined || input.assets !== undefined;
  const schema = hasContent ? await latestSchema(deps.db, principal.vendorId, before.productId) : null;
  return deps.db.transaction(async (tx) => {
    const row = await ownedBrand(tx, principal, id, "update");
    const current = await versionOf(tx, row, row.currentVersion);
    const next = schema
      ? await validated(tx, input.brand ?? current.brand, schema, input.assets ?? {}, current.assets)
      : null;
    const scope = scopeOf(row);
    const isNewContent = next !== null && !isDeepStrictEqual(contentOf(current), next.content);
    const version = row.currentVersion + (isNewContent ? 1 : 0);
    if (next !== null && isNewContent) {
      assertEncodes(scope, row.id, version, next.content);
    }
    const created = next !== null && isNewContent ? await insertVersion(deps, tx, row, version, next) : current;
    const [updated] = await tx
      .update(distributionBrands)
      .set({ name: input.name ?? row.name, currentVersion: version })
      .where(eq(distributionBrands.id, row.id))
      .returning();
    await recordForPrincipal(tx, principal, {
      action: "distribution.brand_updated",
      ...eventOf(scope, deps.now()),
      data: { brandId: row.id, version },
    });
    return brandView(updated as BrandRow, created);
  });
}

function contentOf(row: VersionRow): Content {
  return { schemaVersion: row.schemaVersion, brand: row.brand, assets: row.assets };
}

export async function restoreDistributionBrand(deps: Deps, principal: Principal, id: string, from: number) {
  return deps.db.transaction(async (tx) => {
    const row = await ownedBrand(tx, principal, id, "update");
    const source = await versionOf(tx, row, from);
    const version = row.currentVersion + 1;
    const created = await insertVersion(deps, tx, row, version, { content: contentOf(source), prepared: [] });
    const [updated] = await tx
      .update(distributionBrands)
      .set({ currentVersion: version })
      .where(eq(distributionBrands.id, row.id))
      .returning();
    await recordForPrincipal(tx, principal, {
      action: "distribution.brand_restored",
      ...eventOf(scopeOf(row), deps.now()),
      data: { brandId: row.id, fromVersion: from, version },
    });
    return brandView(updated as BrandRow, created);
  });
}

async function currentVersions(db: Db, rows: readonly BrandRow[]) {
  if (rows.length === 0) {
    return new Map<string, VersionRow>();
  }
  const found = await db
    .select()
    .from(distributionBrandVersions)
    .where(
      or(
        ...rows.map((row) =>
          and(
            eq(distributionBrandVersions.distributionBrandId, row.id),
            eq(distributionBrandVersions.version, row.currentVersion),
          ),
        ),
      ),
    );
  const versions = new Map(found.map((version) => [version.distributionBrandId, version]));
  if (versions.size < rows.length) {
    throw new AppError("not_found", defineMessage("brand version not found"));
  }
  return versions;
}

export async function listDistributionBrands(
  deps: Deps,
  principal: Principal,
  request: PageRequest & { productId?: string | undefined },
) {
  const window = await pageWindow(deps.db, request, "dbr_");
  const rows = await deps.db
    .select()
    .from(distributionBrands)
    .where(
      and(
        visibleBrands(principal),
        request.productId ? eq(distributionBrands.productId, request.productId) : undefined,
        afterPosition(window, BRANDS_ORDER),
      ),
    )
    .orderBy(...orderOf(BRANDS_ORDER))
    .limit(window.limit + 1);
  const shown = rows.slice(0, window.limit);
  const versions = await currentVersions(deps.db, shown);
  const views = new Map(
    shown.flatMap((row) => {
      const version = versions.get(row.id);
      return version ? [[row.id, brandView(row, version)] as const] : [];
    }),
  );
  return toPage(
    rows,
    window,
    (row) => ({ key: row.createdAt, id: row.id }),
    (row) => views.get(row.id) as ReturnType<typeof brandView>,
  );
}

export async function getDistributionBrand(deps: Deps, principal: Principal, id: string) {
  const row = await ownedBrand(deps.db, principal, id);
  return brandView(row, await versionOf(deps.db, row, row.currentVersion));
}

export async function listBrandVersions(
  deps: Deps,
  principal: Principal,
  id: string,
  query: { before?: number | undefined; limit?: number | undefined },
) {
  const row = await ownedBrand(deps.db, principal, id);
  const limit = await pageSize(deps.db, query.limit);
  const rows = await deps.db
    .select()
    .from(distributionBrandVersions)
    .where(
      and(
        eq(distributionBrandVersions.distributionBrandId, row.id),
        query.before === undefined ? undefined : lt(distributionBrandVersions.version, query.before),
      ),
    )
    .orderBy(desc(distributionBrandVersions.version))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return { data: page.map(versionView), nextBefore: rows.length > limit ? (page.at(-1)?.version ?? null) : null };
}

export async function assetsOf(db: Db, row: BrandRow, assets: Record<string, string>) {
  const hashes = Object.values(assets);
  if (hashes.length === 0) {
    return [];
  }
  const stored = await db
    .select()
    .from(distributionBrandAssets)
    .where(
      and(eq(distributionBrandAssets.distributionBrandId, row.id), inArray(distributionBrandAssets.sha256, hashes)),
    );
  const byHash = new Map(stored.map((asset) => [asset.sha256, asset]));
  return Object.entries(assets)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .flatMap(([slot, sha256]) => {
      const asset = byHash.get(sha256);
      const extension = Object.entries(CONTENT_TYPES).find(([, type]) => type === asset?.contentType)?.[0];
      if (!asset || !extension) {
        return [];
      }
      const reference: BrandAsset = { kind: slot, path: `${slot}.${extension}`, sha256 };
      return [{ reference, bytes: asset.bytes }];
    });
}
