import { environments } from "@marquekey/db/enterprise/environments";
import { productModes } from "@marquekey/db/products";
import { defineMessage } from "@marquekey/i18n";
import { and, asc, count, eq, inArray, isNull, sql } from "drizzle-orm";
import { principalActor, recordForPrincipal } from "../../audit/audit.service.ts";
import { assertWithinLimit, capabilityLimit } from "../../capabilities/capabilities.service.ts";
import { type BaseDeps, type Deps, type Principal, scopeOf } from "../../infra/context.ts";
import { AppError, isUniqueViolation } from "../../infra/errors.ts";
import { ownedProduct } from "../../infra/products.ts";
import { vendorSetting } from "../../infra/settings.ts";
import { insertCustomPlans } from "../../plans/plans.system.ts";
import { ensureStoreSettings } from "../../store-settings/store-settings.service.ts";
import { publicRootOf } from "../../trust/trust.roots.ts";
import { createModeTrust } from "../../trust/trust.service.ts";

type EnvironmentRow = typeof environments.$inferSelect;

async function viewOf(db: BaseDeps["db"], row: EnvironmentRow) {
  const root = await publicRootOf(db, scopeOf(row));
  return {
    slug: row.slug,
    mode: row.mode,
    productId: row.productId,
    name: row.name,
    color: row.color,
    publicKey: root?.publicKey ?? null,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function slugTaken(slug: string) {
  return new AppError(
    "environment_exists",
    defineMessage("this product already has the environment {slug}"),
    {
      slug,
    },
    { setting: "slug" },
  );
}

function ownerOf(principal: Principal) {
  return { ...principal, mode: undefined };
}

export async function listEnvironments(
  deps: BaseDeps,
  principal: Principal,
  input: { productId?: string | undefined },
) {
  const rows = await deps.db
    .select()
    .from(environments)
    .where(
      and(
        eq(environments.vendorId, principal.vendorId),
        input.productId === undefined ? undefined : eq(environments.productId, input.productId),
        principal.productIds ? inArray(environments.productId, [...principal.productIds]) : undefined,
      ),
    )
    .orderBy(asc(environments.createdAt), asc(environments.slug));
  return { data: await Promise.all(rows.map((row) => viewOf(deps.db, row))) };
}

export async function createEnvironment(
  deps: Deps,
  principal: Principal,
  input: { productId: string; slug: string; name: string; color: string },
) {
  const now = deps.now();
  const limit = await capabilityLimit(deps, "environments", principal.vendorId);
  const outcome = await deps.db
    .transaction(async (tx) => {
      const product = await ownedProduct(tx, ownerOf(principal), input.productId, "update");
      if (product.archivedAt) {
        throw new AppError("product_archived", defineMessage("the product is archived"));
      }
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`environments:${principal.vendorId}`}))`);
      const active = await tx
        .select({ productId: environments.productId, value: count() })
        .from(environments)
        .where(and(eq(environments.vendorId, principal.vendorId), isNull(environments.archivedAt)))
        .groupBy(environments.productId);
      const onProduct = active.find((row) => row.productId === input.productId)?.value ?? 0;
      const maxPerProduct = await vendorSetting(tx, principal.vendorId, "environments.maxPerProduct");
      if (onProduct >= maxPerProduct) {
        throw new AppError(
          "environment_limit_reached",
          defineMessage("this product already has {limit} environments"),
          {
            limit: maxPerProduct,
          },
        );
      }
      const used = active.reduce((sum, row) => sum + row.value, 0);
      if (limit !== null && used >= limit) {
        return { kind: "limit" as const, used };
      }
      const scope = scopeOf({ vendorId: principal.vendorId, productId: input.productId, mode: `e_${input.slug}` });
      await tx.insert(productModes).values(scope);
      await ensureStoreSettings(tx, scope.vendorId, scope.productId, [scope.mode], now);
      await insertCustomPlans(tx, scope, [scope.mode], now);
      const [row] = await tx
        .insert(environments)
        .values({ ...scope, slug: input.slug, name: input.name, color: input.color, createdAt: now })
        .returning();
      await createModeTrust(deps, tx, principalActor(principal), scope);
      await recordForPrincipal(tx, principal, {
        action: "environment.created",
        vendorId: principal.vendorId,
        at: now,
        data: { productId: input.productId, slug: input.slug, mode: scope.mode },
      });
      return { kind: "created" as const, row: row as EnvironmentRow };
    })
    .catch((error: unknown) => {
      throw isUniqueViolation(error) ? slugTaken(input.slug) : error;
    });
  if (outcome.kind === "limit") {
    await assertWithinLimit(deps, {
      vendorId: principal.vendorId,
      limitKey: "environments",
      used: outcome.used,
      actor: principalActor(principal),
    });
    throw new Error("the environments limit was reached without its error");
  }
  return viewOf(deps.db, outcome.row);
}

async function ownEnvironment(tx: BaseDeps["db"], principal: Principal, productId: string, slug: string) {
  await ownedProduct(tx, principal, productId);
  const [row] = await tx
    .select()
    .from(environments)
    .where(
      and(
        eq(environments.vendorId, principal.vendorId),
        eq(environments.productId, productId),
        eq(environments.mode, principal.mode),
        eq(environments.slug, slug),
      ),
    )
    .for("update");
  if (!row) {
    throw new AppError("not_found", defineMessage("environment not found"));
  }
  return row;
}

export async function updateEnvironment(
  deps: BaseDeps,
  principal: Principal,
  slug: string,
  input: { productId: string; name?: string | undefined; color?: string | undefined },
) {
  const row = await deps.db.transaction(async (tx) => {
    const current = await ownEnvironment(tx, principal, input.productId, slug);
    if (current.archivedAt) {
      throw new AppError("environment_archived", defineMessage("this environment is archived"));
    }
    const [updated] = await tx
      .update(environments)
      .set({ name: input.name ?? current.name, color: input.color ?? current.color })
      .where(
        and(
          eq(environments.vendorId, current.vendorId),
          eq(environments.productId, current.productId),
          eq(environments.slug, current.slug),
        ),
      )
      .returning();
    await recordForPrincipal(tx, principal, {
      action: "environment.updated",
      vendorId: principal.vendorId,
      at: deps.now(),
      data: { productId: current.productId, slug: current.slug },
    });
    return updated as EnvironmentRow;
  });
  return viewOf(deps.db, row);
}

export async function archiveEnvironment(
  deps: BaseDeps,
  principal: Principal,
  slug: string,
  input: { productId: string },
) {
  const now = deps.now();
  const row = await deps.db.transaction(async (tx) => {
    const current = await ownEnvironment(tx, principal, input.productId, slug);
    if (current.archivedAt) {
      return current;
    }
    const [archived] = await tx
      .update(environments)
      .set({ archivedAt: now })
      .where(
        and(
          eq(environments.vendorId, current.vendorId),
          eq(environments.productId, current.productId),
          eq(environments.slug, current.slug),
        ),
      )
      .returning();
    await tx
      .update(productModes)
      .set({ activeIssuerKid: null })
      .where(
        and(
          eq(productModes.vendorId, current.vendorId),
          eq(productModes.productId, current.productId),
          eq(productModes.mode, current.mode),
        ),
      );
    await recordForPrincipal(tx, principal, {
      action: "environment.archived",
      vendorId: principal.vendorId,
      at: now,
      data: { productId: current.productId, slug: current.slug, mode: current.mode },
    });
    return archived as EnvironmentRow;
  });
  return viewOf(deps.db, row);
}
