import { z } from "@hono/zod-openapi";
import { PRODUCT_PACKAGE_FORMAT, type ProductPackageV1, productPackageV1Schema } from "@marquekey/contracts/public";
import { products } from "@marquekey/db/products";
import { FORMAT_LIMITS } from "@marquekey/format/schemas";
import { defineMessage } from "@marquekey/i18n";
import { isEnvironmentMode } from "@marquekey/platform/modes";
import { rootKidOf } from "@marquekey/root-signing";
import { and, eq } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { CatalogFile } from "../catalog/catalog.contract.ts";
import { applyPackageCatalog, exportCatalog } from "../catalog/catalog.import.ts";
import { assertCatalogEditable } from "../catalog/catalog.service.ts";
import { actorOf, type Deps, type Principal, scopeOf, type Tx } from "../infra/context.ts";
import { AppError, isUniqueViolation } from "../infra/errors.ts";
import { SLUG } from "../infra/product-slug.ts";
import { ownedProduct } from "../infra/products.ts";
import { assertOwnerProof } from "../sessions/sessions.service.ts";
import { revocationRoots } from "../trust/trust.multiroot.ts";
import {
  assertPackageRoots,
  currentRoot,
  installPackageRoots,
  latestRevocation,
  modeOf,
  packageInvalid,
  rootRequired,
} from "../trust/trust.service.ts";
import { getProduct, insertProduct } from "./products.service.ts";

export const LOCALE = z
  .string()
  .regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/)
  .max(20);

export const ProductPackage = z
  .strictObject({
    ...productPackageV1Schema.shape,
    slug: SLUG,
    name: z.string().trim().min(1).max(100),
    defaultLocale: LOCALE,
    catalog: CatalogFile,
    roots: z.array(z.strictObject(productPackageV1Schema.shape.roots.element.shape)).min(1).max(FORMAT_LIMITS.roots),
  })
  .openapi("ProductPackage", {
    description:
      "A product of a vendor without secrets: its id, catalog, root public keys and revocation lists. The first root is the current one.",
    example: {
      v: PRODUCT_PACKAGE_FORMAT,
      productId: "prod_01JB7P9K2AQ3XWZ4Y5V6T7S8R9",
      slug: "imported-server",
      name: "Imported Server",
      defaultLocale: "en",
      mode: "test",
      generatedAt: "2026-01-01T00:00:00.000Z",
      catalog: { v: 1, features: [], limits: [] },
      roots: [
        {
          publicKey: "mk_pub_test_11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
          kid: "<thumbprint of the root>",
          revocation: null,
        },
      ],
    },
  });

export type ProductPackageFile = z.infer<typeof ProductPackage>;

export async function buildProductPackage(
  deps: Deps,
  principal: Principal,
  productId: string,
): Promise<ProductPackageV1> {
  const product = await ownedProduct(deps.db, principal, productId);
  await assertCatalogEditable(deps.db, principal.vendorId, productId);
  if (isEnvironmentMode(principal.mode)) {
    throw new AppError("mode_mismatch", defineMessage("this only works in test and live modes"));
  }
  const scope = scopeOf({ vendorId: principal.vendorId, productId, mode: principal.mode });
  const modeRow = await modeOf(deps.db, scope, "none");
  const root = await currentRoot(deps.db, scope, modeRow);
  if (root?.status !== "active") {
    throw rootRequired();
  }
  const packageRoots = await revocationRoots(deps.db, scope, modeRow, deps.now());
  if (packageRoots.length > FORMAT_LIMITS.roots) {
    throw new AppError(
      "root_limit_reached",
      defineMessage("the package carries at most {max} roots; wait until a retired root stops certifying"),
      { max: FORMAT_LIMITS.roots },
    );
  }
  return productPackageV1Schema.parse({
    v: PRODUCT_PACKAGE_FORMAT,
    productId,
    slug: product.slug,
    name: product.name,
    defaultLocale: product.defaultLocale,
    mode: scope.mode,
    generatedAt: deps.now().toISOString(),
    catalog: await exportCatalog(deps, principal, productId),
    roots: await Promise.all(
      packageRoots.map(async (row) => ({
        publicKey: row.publicKey,
        kid: await rootKidOf(row.publicKey),
        revocation: (await latestRevocation(deps.db, scope, row.id))?.token ?? null,
        status: row.status === "active" ? ("active" as const) : ("retired" as const),
        minVersion: row.minVersion,
        certificatesUntil: row.certificatesUntil?.toISOString() ?? null,
      })),
    ),
  });
}

async function importInto(deps: Deps, tx: Tx, principal: Principal, file: ProductPackageFile) {
  const generatedAt = new Date(file.generatedAt);
  const scope = { vendorId: principal.vendorId, productId: file.productId, mode: file.mode };
  const [existing] = await tx
    .select({ id: products.id })
    .from(products)
    .where(and(eq(products.vendorId, scope.vendorId), eq(products.id, scope.productId)))
    .for("update");
  if (!existing) {
    await insertProduct(deps, tx, principal, {
      id: file.productId,
      slug: file.slug,
      name: file.name,
      defaultLocale: file.defaultLocale,
      restoredFrom: [],
      localTrust: false,
    });
  }
  const mode = await modeOf(tx, scope, "update");
  if (mode.packageGeneratedAt === null && mode.rootId !== null) {
    throw packageInvalid(defineMessage("this product has its own root on this server"));
  }
  if (mode.packageGeneratedAt !== null && generatedAt < mode.packageGeneratedAt) {
    throw new AppError("package_outdated", defineMessage("a newer package of this product is already imported"));
  }
  const now = deps.now();
  await applyPackageCatalog(tx, principal, file.productId, file.catalog, now);
  await installPackageRoots(deps, tx, actorOf(principal), { scope, roots: file.roots, generatedAt });
  await recordEvent(tx, actorOf(principal), {
    action: "product.package_imported",
    ...scope,
    at: now,
    data: { productId: file.productId, mode: file.mode, generatedAt: file.generatedAt, isNew: !existing },
  });
}

export async function importProductPackage(deps: Deps, principal: Principal, file: ProductPackageFile) {
  await assertOwnerProof(deps, principal);
  if (file.mode !== principal.mode) {
    throw new AppError(
      "mode_mismatch",
      defineMessage("switch the dashboard to {mode} mode to import this package"),
      { mode: file.mode },
      { mode: file.mode },
    );
  }
  await assertPackageRoots(
    scopeOf({ vendorId: principal.vendorId, productId: file.productId, mode: file.mode }),
    file.roots,
  );
  await deps.db
    .transaction((tx) => importInto(deps, tx, principal, file))
    .catch((error: unknown) => {
      throw isUniqueViolation(error)
        ? new AppError(
            "product_exists",
            defineMessage("the slug {slug} is taken, or this product already exists"),
            {
              slug: file.slug,
            },
            { setting: "slug" },
          )
        : error;
    });
  return getProduct(deps, principal, file.productId);
}
