import { LIVE_OR_TEST_MODES, modeSchema } from "@marquekey/contracts/primitives";
import type { Db, Tx } from "@marquekey/db";
import { licenseDocuments } from "@marquekey/db/licenses";
import { productHosts } from "@marquekey/db/product-hosts";
import { productModes, products, type SALE_MODES } from "@marquekey/db/products";
import { isSourceUrl } from "@marquekey/format/schemas";
import type { Locale } from "@marquekey/i18n";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { addSeconds } from "@marquekey/platform/time";
import type { RootFile } from "@marquekey/root-signing";
import { and, asc, count, eq, gt, inArray, isNotNull, isNull, max, or, sql } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { assertWithinPlan } from "../cloud-plans/cloud-plans.limits.ts";
import { assertLiveWrite } from "../infra/authz.ts";
import { actorOf, type BaseDeps, type Deps, type Principal } from "../infra/context.ts";
import { AppError, isUniqueViolation, notFound } from "../infra/errors.ts";
import { vendorSourceUrl } from "../infra/host-routing.ts";
import { translate } from "../infra/i18n.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { ownedProduct, type ProductRow } from "../infra/products.ts";
import { instanceSetting } from "../infra/settings.ts";
import { vendorRoleAllows } from "../permissions/permissions.service.ts";
import { insertCustomPlans } from "../plans/plans.system.ts";
import { assertOwnerProof } from "../sessions/sessions.service.ts";
import { ensureStoreSettings } from "../store-settings/store-settings.service.ts";
import {
  assertSigningActive,
  createModeTrust,
  invalidRootFile,
  modeOf,
  readImportedRootFile,
  restoreModeTrust,
} from "../trust/trust.service.ts";
import { evaluateGoLiveChecks } from "./products.go-live.registry.ts";

const PRODUCTS_ORDER: Keyset = { sort: products.slug, id: products.id, direction: "asc" };

export function productArchived() {
  return new AppError("product_archived", defineMessage("the product is archived"));
}

export async function recordConfigEvent(
  tx: Tx,
  principal: Principal,
  action: Parameters<typeof recordEvent>[2]["action"],
  at: Date,
  data: Record<string, unknown>,
) {
  await recordEvent(tx, actorOf(principal), { action, vendorId: principal.vendorId, at, data });
}

export function publicHostOf(deps: Pick<BaseDeps, "config">): string {
  return new URL(deps.config.MARQUEKEY_PUBLIC_URL).hostname;
}

export function hostOfSrc(srcUrl: string | null, deps: Pick<BaseDeps, "config">): string {
  return srcUrl === null ? publicHostOf(deps) : new URL(srcUrl).hostname;
}

function visibleTo(principal: Principal) {
  const ids = principal.productIds;
  return ids ? inArray(products.id, [...ids]) : undefined;
}

async function modesOf(db: Db | Tx, vendorId: string, productIds: string[]) {
  if (productIds.length === 0) {
    return new Map<string, (typeof productModes.$inferSelect)[]>();
  }
  const rows = await db
    .select()
    .from(productModes)
    .where(and(eq(productModes.vendorId, vendorId), inArray(productModes.productId, productIds)))
    .orderBy(asc(productModes.mode));
  const byProduct = new Map<string, (typeof productModes.$inferSelect)[]>();
  for (const row of rows) {
    byProduct.set(row.productId, [...(byProduct.get(row.productId) ?? []), row]);
  }
  return byProduct;
}

export function productView(row: ProductRow, modes: (typeof productModes.$inferSelect)[]) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    defaultLocale: row.defaultLocale,
    srcUrl: row.srcUrl,
    hostnameReporting: row.hostnameReporting,
    labelsReporting: row.labelsReporting,
    customerNameInDocument: row.customerNameInDocument,
    saleMode: row.saleMode,
    modes: [...modes]
      .sort((a, b) => Number(b.mode === "test") - Number(a.mode === "test"))
      .map((mode) => ({
        mode: modeSchema.parse(mode.mode),
        trustMode: mode.trustMode,
        hasRoot: mode.rootId !== null,
        wentLiveAt: mode.wentLiveAt?.toISOString() ?? null,
      })),
    archivedAt: row.archivedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function archivedFilterOf(mode: "include" | "only" | undefined) {
  if (mode === "include") {
    return undefined;
  }
  return mode === "only" ? isNotNull(products.archivedAt) : isNull(products.archivedAt);
}

export async function listProducts(
  deps: BaseDeps,
  principal: Principal,
  request: PageRequest & { archived?: "include" | "only" | undefined },
) {
  const window = await pageWindow(deps.db, request, "prod_");
  const archivedFilter = archivedFilterOf(request.archived);
  const rows = await deps.db
    .select()
    .from(products)
    .where(
      and(
        eq(products.vendorId, principal.vendorId),
        visibleTo(principal),
        archivedFilter,
        afterPosition(window, PRODUCTS_ORDER),
      ),
    )
    .orderBy(...orderOf(PRODUCTS_ORDER))
    .limit(window.limit + 1);
  const modes = await modesOf(
    deps.db,
    principal.vendorId,
    rows.slice(0, window.limit).map((row) => row.id),
  );
  return toPage(
    rows,
    window,
    (row) => ({ key: row.slug, id: row.id }),
    (row) => productView(row, modes.get(row.id) ?? []),
  );
}

export async function getProduct(deps: BaseDeps, principal: Principal, id: string) {
  const row = await ownedProduct(deps.db, principal, id);
  return productView(row, (await modesOf(deps.db, principal.vendorId, [row.id])).get(row.id) ?? []);
}

interface CreateProductInput {
  slug: string;
  name: string;
  defaultLocale?: string | undefined;
  saleMode?: (typeof SALE_MODES)[number] | undefined;
}

async function lockVendorProducts(tx: Tx, vendorId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`products:${vendorId}`}, 0))`);
}

async function assertRoomForProduct(tx: Tx, vendorId: string, now: Date) {
  const limit = await instanceSetting(tx, "products.maxPerVendor");
  const [counted] = await tx
    .select({ total: count() })
    .from(products)
    .where(and(eq(products.vendorId, vendorId), isNull(products.archivedAt)));
  if ((counted?.total ?? 0) >= limit) {
    throw new AppError(
      "catalog_limit_reached",
      defineMessage("this vendor already has {limit} products"),
      { limit },
      {
        limit,
      },
    );
  }
  await assertWithinPlan(tx, { vendorId, limit: "products" }, now);
}

export async function insertProduct(
  deps: Deps,
  tx: Tx,
  principal: Principal,
  input: CreateProductInput & { id: string; restoredFrom: readonly RootFile[]; localTrust?: boolean },
) {
  const now = deps.now();
  await lockVendorProducts(tx, principal.vendorId);
  await assertRoomForProduct(tx, principal.vendorId, now);
  const [row] = await tx
    .insert(products)
    .values({
      id: input.id,
      vendorId: principal.vendorId,
      slug: input.slug,
      name: input.name,
      defaultLocale: input.defaultLocale ?? "en",
      saleMode: input.saleMode ?? "sales_led",
      srcUrl: await vendorSourceUrl(tx, principal.vendorId),
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  if (!row) {
    throw new Error("the product was not inserted");
  }
  await tx
    .insert(productModes)
    .values(LIVE_OR_TEST_MODES.map((mode) => ({ vendorId: principal.vendorId, productId: input.id, mode })));
  await ensureStoreSettings(tx, principal.vendorId, input.id, LIVE_OR_TEST_MODES, now);
  await insertCustomPlans(tx, { vendorId: principal.vendorId, productId: input.id }, LIVE_OR_TEST_MODES, now);
  const actor = actorOf(principal);
  for (const mode of LIVE_OR_TEST_MODES) {
    const scope = { vendorId: principal.vendorId, productId: input.id, mode };
    const file = input.restoredFrom.find((candidate) => candidate.mode === mode);
    if (file) {
      await restoreModeTrust(deps, tx, actor, { scope, file, certifyIssuer: true });
    } else if (mode === "test" && input.localTrust !== false) {
      await createModeTrust(deps, tx, actor, scope);
    }
  }
  await recordConfigEvent(tx, principal, "product.created", now, {
    productId: input.id,
    slug: input.slug,
    restoredModes: input.restoredFrom.map((file) => file.mode),
  });
  return productView(row, (await modesOf(tx, principal.vendorId, [input.id])).get(input.id) ?? []);
}

export async function createProduct(deps: Deps, principal: Principal, input: CreateProductInput) {
  if (
    principal.apiKey?.productIds ||
    principal.grants?.key ||
    !vendorRoleAllows(principal, "products:manage", "write", "test")
  ) {
    throw new AppError("forbidden", defineMessage("your credential is limited to some products"));
  }
  if (principal.mode !== "test") {
    throw new AppError("mode_mismatch", defineMessage("switch to test mode to create a product"), {}, { mode: "test" });
  }
  const id = newId("prod_", deps.now());
  return deps.db
    .transaction((tx) => insertProduct(deps, tx, principal, { ...input, id, restoredFrom: [] }))
    .catch((error: unknown) => {
      throw isUniqueViolation(error)
        ? new AppError(
            "product_exists",
            defineMessage("a product with the slug {slug} already exists"),
            {
              slug: input.slug,
            },
            { setting: "slug" },
          )
        : error;
    });
}

export async function restoreProduct(
  deps: Deps,
  principal: Principal,
  input: CreateProductInput & { roots: readonly unknown[] },
) {
  await assertOwnerProof(deps, principal);
  const files = await Promise.all(input.roots.map(readImportedRootFile));
  const [first] = files;
  const modes = new Set(files.map((file) => file.mode));
  if (!first || modes.size !== files.length || files.some((file) => file.product !== first.product)) {
    throw invalidRootFile("mixed");
  }
  return deps.db
    .transaction((tx) => insertProduct(deps, tx, principal, { ...input, id: first.product, restoredFrom: files }))
    .catch((error: unknown) => {
      throw isUniqueViolation(error)
        ? new AppError(
            "product_exists",
            defineMessage("the slug {slug} is taken, or this product already exists"),
            {
              slug: input.slug,
            },
            { setting: "slug" },
          )
        : error;
    });
}

interface UpdateProductInput {
  name?: string | undefined;
  defaultLocale?: string | undefined;
  srcUrl?: string | null | undefined;
  hostnameReporting?: boolean | undefined;
  labelsReporting?: boolean | undefined;
  customerNameInDocument?: boolean | undefined;
  keepAlias?: boolean | undefined;
}

function normalizeSrcUrl(deps: Pick<BaseDeps, "config">, value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AppError(
      "invalid_request",
      defineMessage("srcUrl: enter the base address, like https://licenses.example.com"),
      {},
      { setting: "srcUrl" },
    );
  }
  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new AppError(
      "invalid_request",
      defineMessage("srcUrl: enter the base address, like https://licenses.example.com"),
      {},
      { setting: "srcUrl" },
    );
  }
  if (!isSourceUrl(url.origin)) {
    throw new AppError(
      "invalid_request",
      defineMessage(
        "srcUrl: use https and a host name of letters, digits, hyphens and dots, like https://licenses.example.com",
      ),
      {},
      { setting: "srcUrl" },
    );
  }
  return url.origin === new URL(deps.config.MARQUEKEY_PUBLIC_URL).origin ? null : url.origin;
}

async function liveDocumentsOfHost(
  db: Db | Tx,
  vendorId: string,
  productId: string,
  host: string,
  defaultHost: string,
  now: Date,
) {
  const graceSeconds = await instanceSetting(db, "productHosts.aliasGraceSeconds");
  const hostValue = sql<string>`coalesce(${licenseDocuments.srcHost}, ${defaultHost})`;
  const [row] = await db
    .select({ total: count(), until: max(licenseDocuments.exp) })
    .from(licenseDocuments)
    .where(
      and(
        eq(licenseDocuments.vendorId, vendorId),
        eq(licenseDocuments.productId, productId),
        sql`${hostValue} = ${host}`,
        gt(licenseDocuments.exp, addSeconds(now, -graceSeconds)),
      ),
    );
  return { total: row?.total ?? 0, until: row?.until ?? null };
}

function plainChanges(input: UpdateProductInput) {
  const changes: Partial<typeof products.$inferInsert> = {};
  const fields = ["name", "defaultLocale", "hostnameReporting", "labelsReporting", "customerNameInDocument"] as const;
  for (const field of fields) {
    const value = input[field];
    if (value !== undefined) {
      Object.assign(changes, { [field]: value });
    }
  }
  return changes;
}

export async function updateProduct(deps: BaseDeps, principal: Principal, id: string, input: UpdateProductInput) {
  assertLiveWrite(principal, "products:manage", "catalog_requires_live", id);
  return applyProductUpdate(deps, principal, id, input);
}

export async function applyProductUpdate(deps: BaseDeps, principal: Principal, id: string, input: UpdateProductInput) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const current = await ownedProduct(tx, principal, id, "update");
    const changes = plainChanges(input);
    if (input.srcUrl !== undefined) {
      const next = input.srcUrl === null ? null : normalizeSrcUrl(deps, input.srcUrl);
      if (next !== current.srcUrl) {
        await assertSrcChange(tx, deps, principal, current, next, input.keepAlias === true, now);
        changes.srcUrl = next;
      }
    }
    const changed = Object.keys(changes);
    if (changed.length === 0) {
      return productView(current, (await modesOf(tx, principal.vendorId, [id])).get(id) ?? []);
    }
    const values = { ...changes, updatedAt: now };
    await tx
      .update(products)
      .set(values)
      .where(and(eq(products.vendorId, principal.vendorId), eq(products.id, id)));
    await recordConfigEvent(tx, principal, "product.updated", now, { productId: id, fields: changed });
    return productView({ ...current, ...values }, (await modesOf(tx, principal.vendorId, [id])).get(id) ?? []);
  });
}

async function assertSrcChange(
  tx: Tx,
  deps: Pick<BaseDeps, "config">,
  principal: Principal,
  current: ProductRow,
  next: string | null,
  keepAlias: boolean,
  now: Date,
) {
  const defaultHost = publicHostOf(deps);
  const nextHost = hostOfSrc(next, deps);
  const vendorSource = await vendorSourceUrl(tx, principal.vendorId);
  if (nextHost !== defaultHost && next !== vendorSource) {
    const [host] = await tx
      .select({ id: productHosts.id })
      .from(productHosts)
      .where(
        and(
          eq(productHosts.vendorId, principal.vendorId),
          eq(productHosts.productId, current.id),
          eq(productHosts.host, nextHost),
          isNotNull(productHosts.verifiedAt),
          isNull(productHosts.resellerId),
          or(isNull(productHosts.mode), eq(productHosts.mode, "live")),
        ),
      );
    if (!host) {
      throw new AppError(
        "host_not_verified",
        defineMessage("{host} is not a verified host of this product"),
        { host: nextHost },
        { host: nextHost },
      );
    }
  }
  const previousHost = hostOfSrc(current.srcUrl, deps);
  if (previousHost === nextHost || keepAlias) {
    return;
  }
  const used = await liveDocumentsOfHost(tx, principal.vendorId, current.id, previousHost, defaultHost, now);
  if (used.total > 0) {
    throw new AppError(
      "host_in_use",
      defineMessage("{count} documents in use were signed with {host}"),
      { count: used.total, host: previousHost },
      { count: used.total, host: previousHost },
    );
  }
}

export async function moveVendorSource(tx: Tx, vendorId: string, from: string, to: string, at: Date) {
  await tx
    .update(products)
    .set({ srcUrl: to, updatedAt: at })
    .where(and(eq(products.vendorId, vendorId), eq(products.srcUrl, from)));
}

export async function setArchived(deps: BaseDeps, principal: Principal, id: string, archived: boolean) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    if (!archived) {
      await lockVendorProducts(tx, principal.vendorId);
    }
    const current = await ownedProduct(tx, principal, id);
    if ((current.archivedAt !== null) === archived) {
      return productView(current, (await modesOf(tx, principal.vendorId, [id])).get(id) ?? []);
    }
    if (!archived) {
      await assertRoomForProduct(tx, principal.vendorId, now);
    }
    const [row] = await tx
      .update(products)
      .set({ archivedAt: archived ? now : null, updatedAt: now })
      .where(and(eq(products.vendorId, principal.vendorId), eq(products.id, id)))
      .returning();
    if (!row) {
      throw notFound("product");
    }
    await recordConfigEvent(tx, principal, archived ? "product.archived" : "product.unarchived", now, {
      productId: id,
    });
    return productView(row, (await modesOf(tx, principal.vendorId, [id])).get(id) ?? []);
  });
}

export async function assertProductAccepts(
  db: Db | Tx,
  scope: { vendorId: string; productId: string; mode: string },
): Promise<ProductRow> {
  const [row] = await db
    .select({ product: products, wentLiveAt: productModes.wentLiveAt })
    .from(products)
    .innerJoin(
      productModes,
      and(
        eq(productModes.vendorId, products.vendorId),
        eq(productModes.productId, products.id),
        eq(productModes.mode, scope.mode),
      ),
    )
    .where(and(eq(products.vendorId, scope.vendorId), eq(products.id, scope.productId)));
  if (!row) {
    throw new AppError("unknown_product", defineMessage("the product does not exist"));
  }
  if (row.product.archivedAt !== null) {
    throw productArchived();
  }
  if (scope.mode === "live" && row.wentLiveAt === null) {
    throw new AppError(
      "live_not_ready",
      defineMessage("live mode is not ready: finish Go live first"),
      {},
      { items: [] },
    );
  }
  return row.product;
}

export async function goLiveChecklist(deps: Deps, principal: Principal, id: string, locale: Locale) {
  const product = await ownedProduct(deps.db, principal, id);
  const items = await evaluateGoLiveChecks(deps, { vendorId: principal.vendorId, product }, (message) =>
    translate(locale, message),
  );
  return { productId: product.id, items, ready: items.every((item) => !item.required || item.done) };
}

export async function goLive(deps: Deps, principal: Principal, id: string, locale: Locale) {
  await assertOwnerProof(deps, principal);
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const product = await ownedProduct(tx, principal, id);
    if (product.archivedAt !== null) {
      throw productArchived();
    }
    await assertSigningActive(tx);
    const mode = await modeOf(tx, { vendorId: principal.vendorId, productId: id, mode: "live" }, "update");
    if (mode.wentLiveAt === null) {
      const items = await evaluateGoLiveChecks(
        { ...deps, db: tx },
        { vendorId: principal.vendorId, product },
        (message) => translate(locale, message),
      );
      const pending = items.filter((item) => item.required && !item.done);
      if (pending.length > 0) {
        throw new AppError(
          "live_not_ready",
          defineMessage("{count} required items are pending before going live"),
          { count: pending.length },
          { items },
        );
      }
      await tx
        .update(productModes)
        .set({ wentLiveAt: now })
        .where(
          and(
            eq(productModes.vendorId, principal.vendorId),
            eq(productModes.productId, id),
            eq(productModes.mode, "live"),
            isNull(productModes.wentLiveAt),
          ),
        );
      await recordConfigEvent(tx, principal, "mode.went_live", now, { productId: id, mode: "live" });
    }
    const [row] = await tx.select().from(products).where(eq(products.id, id));
    return productView(row ?? product, (await modesOf(tx, principal.vendorId, [id])).get(id) ?? []);
  });
}

export async function productForDocument(db: Db | Tx, vendorId: string, productId: string) {
  const [row] = await db
    .select()
    .from(products)
    .where(and(eq(products.vendorId, vendorId), eq(products.id, productId)));
  return row ?? null;
}

export async function aliasUntilFor(
  db: Db | Tx,
  vendorId: string,
  productId: string,
  host: string,
  defaultHost: string,
  now: Date,
) {
  const graceSeconds = await instanceSetting(db, "productHosts.aliasGraceSeconds");
  const used = await liveDocumentsOfHost(db, vendorId, productId, host, defaultHost, now);
  return { total: used.total, aliasUntil: used.until ? addSeconds(used.until, graceSeconds) : null };
}
