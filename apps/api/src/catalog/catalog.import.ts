import type { Tx } from "@marquekey/db";
import { productFeatures, productLimits } from "@marquekey/db/catalog";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, asc, eq } from "drizzle-orm";
import type { BaseDeps, Principal } from "../infra/context.ts";
import { assertDocumentsFit } from "../infra/document-fit.ts";
import { AppError } from "../infra/errors.ts";
import { canonicalJson } from "../infra/json.ts";
import { ownedProduct } from "../infra/products.ts";
import { readSettings } from "../infra/settings.ts";
import { assertLanguageCount } from "../infra/text-languages.ts";
import { assertCatalogKey } from "./catalog.keys.ts";
import { assertLimitShape } from "./catalog.limits.ts";
import { latestSchema, saveSchema } from "./catalog.schemas.ts";
import {
  assertCatalogEditable,
  assertNotInUse,
  cleanLabels,
  type FeatureRow,
  type Labels,
  type LimitRow,
  limitReached,
  recordCatalogChange,
} from "./catalog.service.ts";

const CATALOG_FORMAT = 1;

export async function exportCatalog(deps: BaseDeps, principal: Principal, productId: string) {
  const product = await ownedProduct(deps.db, principal, productId);
  const scope = { vendorId: principal.vendorId, productId };
  const features = await deps.db
    .select()
    .from(productFeatures)
    .where(and(eq(productFeatures.vendorId, scope.vendorId), eq(productFeatures.productId, productId)))
    .orderBy(asc(productFeatures.key));
  const limits = await deps.db
    .select()
    .from(productLimits)
    .where(and(eq(productLimits.vendorId, scope.vendorId), eq(productLimits.productId, productId)))
    .orderBy(asc(productLimits.key));
  const latest = await latestSchema(deps.db, scope.vendorId, productId);
  return {
    v: CATALOG_FORMAT,
    product: product.slug,
    features: features.map((row) => ({
      code: row.key,
      labels: row.labels,
      sellable: row.sellable,
      archived: row.archivedAt !== null,
    })),
    limits: limits.map((row) => ({
      code: row.key,
      featureCode: row.featureKey,
      unit: row.unit,
      labels: row.labels,
      archived: row.archivedAt !== null,
    })),
    metadataSchema: latest ? latest.schema : null,
    msv: latest ? latest.version : null,
  };
}

export interface CatalogFile {
  v: number;
  product?: string | undefined;
  features: {
    code: string;
    labels?: Labels | undefined;
    sellable?: boolean | undefined;
    archived?: boolean | undefined;
  }[];
  limits: {
    code: string;
    featureCode?: string | null | undefined;
    unit?: string | null | undefined;
    labels?: Labels | undefined;
    archived?: boolean | undefined;
  }[];
  metadataSchema?: unknown;
  msv?: number | null | undefined;
}

interface Tally {
  created: number;
  updated: number;
  archived: number;
  unarchived: number;
  unchanged: number;
}

const newTally = (): Tally => ({ created: 0, updated: 0, archived: 0, unarchived: 0, unchanged: 0 });

type Scope = { vendorId: string; productId: string };

interface ImportedItem {
  code: string;
  archived?: boolean | undefined;
}

interface Adapter<Row extends { key: string; archivedAt: Date | null }, Item extends ImportedItem, Values> {
  kind: "feature" | "limit";
  rows: Row[];
  valuesOf: (item: Item, row: Row | undefined) => Values;
  isSame: (row: Row, values: Values) => boolean;
  insert: (tx: Tx, scope: Scope, id: string, values: Values, archivedAt: Date | null, now: Date) => Promise<void>;
  update: (tx: Tx, scope: Scope, id: string, values: Values, archivedAt: Date | null) => Promise<void>;
  archive: (tx: Tx, scope: Scope, id: string, at: Date) => Promise<void>;
}

async function syncItems<Row extends { key: string; archivedAt: Date | null }, Item extends ImportedItem, Values>(
  tx: Tx,
  scope: Scope,
  adapter: Adapter<Row, Item, Values>,
  items: Item[],
  options: { prune: boolean; keepInUse: boolean },
  now: Date,
): Promise<Tally> {
  const { prune, keepInUse } = options;
  const tally = newTally();
  for (const item of items) {
    const row = adapter.rows.find((candidate) => candidate.key === item.code);
    const wantsArchived = item.archived === true;
    const values = adapter.valuesOf(item, row);
    if (!row) {
      await adapter.insert(tx, scope, item.code, values, wantsArchived ? now : null, now);
      tally.created += 1;
      continue;
    }
    const sameState = (row.archivedAt !== null) === wantsArchived;
    if (!sameState && wantsArchived && keepInUse) {
      await assertNotInUse(tx, scope, adapter.kind, item.code);
    }
    if (sameState && adapter.isSame(row, values)) {
      tally.unchanged += 1;
      continue;
    }
    await adapter.update(tx, scope, item.code, values, wantsArchived ? (row.archivedAt ?? now) : null);
    if (sameState) {
      tally.updated += 1;
    } else {
      tally[wantsArchived ? "archived" : "unarchived"] += 1;
    }
  }
  if (prune) {
    const listed = new Set(items.map((item) => item.code));
    for (const row of adapter.rows.filter((candidate) => !listed.has(candidate.key) && !candidate.archivedAt)) {
      await assertNotInUse(tx, scope, adapter.kind, row.key);
      await adapter.archive(tx, scope, row.key, now);
      tally.archived += 1;
    }
  }
  return tally;
}

const featureAdapter = (rows: FeatureRow[]) =>
  ({
    kind: "feature",
    rows,
    valuesOf: (item, row) => ({
      labels: item.labels === undefined ? (row?.labels ?? {}) : cleanLabels(item.labels),
      sellable: item.sellable ?? row?.sellable ?? true,
    }),
    isSame: (row, values) =>
      canonicalJson(row.labels) === canonicalJson(values.labels) && row.sellable === values.sellable,
    insert: async (tx, scope, id, values, archivedAt, now) => {
      await tx.insert(productFeatures).values({ id: newId("feat_", now), ...scope, key: id, ...values, archivedAt });
    },
    update: async (tx, scope, id, values, archivedAt) => {
      await tx
        .update(productFeatures)
        .set({ ...values, archivedAt })
        .where(
          and(
            eq(productFeatures.vendorId, scope.vendorId),
            eq(productFeatures.productId, scope.productId),
            eq(productFeatures.key, id),
          ),
        );
    },
    archive: async (tx, scope, id, at) => {
      await tx
        .update(productFeatures)
        .set({ archivedAt: at })
        .where(
          and(
            eq(productFeatures.vendorId, scope.vendorId),
            eq(productFeatures.productId, scope.productId),
            eq(productFeatures.key, id),
          ),
        );
    },
  }) satisfies Adapter<
    FeatureRow,
    CatalogFile["features"][number],
    { labels: Record<string, string>; sellable: boolean }
  >;

type LimitValues = { featureKey: string | null; unit: string | null; labels: Record<string, string> };

function featureOf(item: { code: string; featureCode?: string | null | undefined }, row: LimitRow | undefined) {
  const requested = item.featureCode === undefined ? (row?.featureKey ?? null) : item.featureCode;
  if (row && requested !== row.featureKey) {
    throw new AppError(
      "invalid_request",
      defineMessage("featureCode: a limit cannot move to another feature"),
      {},
      { code: item.code },
    );
  }
  return requested;
}

const limitAdapter = (rows: LimitRow[]) =>
  ({
    kind: "limit",
    rows,
    valuesOf: (item, row) => ({
      featureKey: featureOf(item, row),
      unit: item.unit === undefined ? (row?.unit ?? null) : item.unit,
      labels: item.labels === undefined ? (row?.labels ?? {}) : cleanLabels(item.labels),
    }),
    isSame: (row, values) =>
      row.featureKey === values.featureKey &&
      row.unit === values.unit &&
      canonicalJson(row.labels) === canonicalJson(values.labels),
    insert: async (tx, scope, id, values, archivedAt, now) => {
      await tx.insert(productLimits).values({ id: newId("lim_", now), ...scope, key: id, ...values, archivedAt });
    },
    update: async (tx, scope, id, values, archivedAt) => {
      await tx
        .update(productLimits)
        .set({ ...values, archivedAt })
        .where(
          and(
            eq(productLimits.vendorId, scope.vendorId),
            eq(productLimits.productId, scope.productId),
            eq(productLimits.key, id),
          ),
        );
    },
    archive: async (tx, scope, id, at) => {
      await tx
        .update(productLimits)
        .set({ archivedAt: at })
        .where(
          and(
            eq(productLimits.vendorId, scope.vendorId),
            eq(productLimits.productId, scope.productId),
            eq(productLimits.key, id),
          ),
        );
    },
  }) satisfies Adapter<LimitRow, CatalogFile["limits"][number], LimitValues>;

function validateCatalogFile(file: CatalogFile) {
  if (file.v !== CATALOG_FORMAT) {
    throw new AppError(
      "invalid_request",
      defineMessage("v: this catalog file version is not supported"),
      {},
      { setting: "v" },
    );
  }
  for (const item of [...file.features, ...file.limits]) {
    assertCatalogKey(item.code);
  }
  if (new Set(file.features.map((item) => item.code)).size !== file.features.length) {
    throw new AppError("invalid_request", defineMessage("features: an id is repeated"), {}, { setting: "features" });
  }
  if (new Set(file.limits.map((item) => item.code)).size !== file.limits.length) {
    throw new AppError("invalid_request", defineMessage("limits: an id is repeated"), {}, { setting: "limits" });
  }
  for (const item of file.limits) {
    assertLimitShape(item.code, item.featureCode);
  }
}

async function assertImportFits(
  tx: Tx,
  file: CatalogFile,
  current: { features: FeatureRow[]; limits: LimitRow[] },
  prune: boolean,
) {
  const settings = await readSettings(tx, ["catalog.maxFeatures", "catalog.maxLimits"]);
  for (const item of [...file.features, ...file.limits]) {
    await assertLanguageCount(tx, { labels: item.labels });
  }
  const featureIds = new Set([...current.features.map((row) => row.key), ...file.features.map((item) => item.code)]);
  const limitIds = new Set([...current.limits.map((row) => row.key), ...file.limits.map((item) => item.code)]);
  if (featureIds.size > settings["catalog.maxFeatures"]) {
    throw limitReached("features", settings["catalog.maxFeatures"]);
  }
  if (limitIds.size > settings["catalog.maxLimits"]) {
    throw limitReached("limits", settings["catalog.maxLimits"]);
  }
  const listed = new Set(file.features.map((item) => item.code));
  const active = new Set([
    ...file.features.filter((item) => item.archived !== true).map((item) => item.code),
    ...current.features
      .filter((row) => row.archivedAt === null && !listed.has(row.key) && !prune)
      .map((row) => row.key),
  ]);
  const existing = new Set(current.limits.map((row) => row.key));
  for (const item of file.limits) {
    if (item.featureCode && !existing.has(item.code) && !active.has(item.featureCode)) {
      throw new AppError(
        "invalid_feature_key",
        defineMessage("featureCode: {key} is not an active feature of this product"),
        { key: item.featureCode },
        { key: item.featureCode },
      );
    }
  }
}

export async function importCatalog(
  deps: BaseDeps,
  principal: Principal,
  productId: string,
  file: CatalogFile,
  prune: boolean,
) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    await ownedProduct(tx, principal, productId, "update");
    await assertCatalogEditable(tx, principal.vendorId, productId);
    validateCatalogFile(file);
    return applyCatalogFile(tx, principal, productId, file, { prune, keepInUse: true }, now);
  });
}

export async function applyPackageCatalog(
  tx: Tx,
  principal: Principal,
  productId: string,
  file: CatalogFile,
  now: Date,
) {
  validateCatalogFile(file);
  return applyCatalogFile(tx, principal, productId, file, { prune: false, keepInUse: false }, now);
}

async function applyCatalogFile(
  tx: Tx,
  principal: Principal,
  productId: string,
  file: CatalogFile,
  options: { prune: boolean; keepInUse: boolean },
  now: Date,
) {
  const { prune } = options;
  const scope = { vendorId: principal.vendorId, productId };
  const current = {
    features: await tx
      .select()
      .from(productFeatures)
      .where(and(eq(productFeatures.vendorId, scope.vendorId), eq(productFeatures.productId, productId))),
    limits: await tx
      .select()
      .from(productLimits)
      .where(and(eq(productLimits.vendorId, scope.vendorId), eq(productLimits.productId, productId))),
  };
  await assertImportFits(tx, file, current, prune);
  const features = await syncItems(tx, scope, featureAdapter(current.features), file.features, options, now);
  const limits = await syncItems(tx, scope, limitAdapter(current.limits), file.limits, options, now);
  await assertDocumentsFit(tx, scope);
  let metadataSchema: "created" | "unchanged" | "absent" = "absent";
  if (file.metadataSchema) {
    const importedVersion = options.keepInUse ? undefined : (file.msv ?? undefined);
    const saved = await saveSchema(tx, principal, productId, file.metadataSchema, now, importedVersion);
    metadataSchema = saved.created ? "created" : "unchanged";
  }
  const changedItems = (tally: Tally) => tally.created + tally.updated + tally.archived + tally.unarchived > 0;
  if (changedItems(features) || changedItems(limits)) {
    await recordCatalogChange(tx, principal, productId, now, { entity: "import", change: "imported", prune });
  }
  return { features, limits, metadataSchema };
}
