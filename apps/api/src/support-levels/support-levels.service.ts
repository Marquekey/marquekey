import type { Db, Tx } from "@marquekey/db";
import { planStoreTerms, supportLevels } from "@marquekey/db/store-pricing";
import { defineMessage } from "@marquekey/i18n";
import { SUPPORT_LEVEL_TEMPLATE } from "@marquekey/i18n/support-levels";
import { newId } from "@marquekey/platform/ids";
import { and, count, eq, inArray, isNull, type SQL } from "drizzle-orm";
import { recordForPrincipal } from "../audit/audit.service.ts";
import type { BaseDeps, Principal } from "../infra/context.ts";
import { AppError, isUniqueViolation } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { archivedFilter } from "../infra/scope.ts";
import { readVendorSettings } from "../infra/settings.ts";
import { assertLanguageCount } from "../infra/text-languages.ts";
import { type StoreScope, writableProduct } from "../prices/prices.scope.ts";

export type SupportLevelRow = typeof supportLevels.$inferSelect;

const LEVELS_ORDER: Keyset = { sort: supportLevels.createdAt, id: supportLevels.id, direction: "asc" };

export function supportLevelView(row: SupportLevelRow) {
  return {
    id: row.id,
    productId: row.productId,
    slug: row.key,
    rank: row.rank,
    labels: row.labels,
    content: row.content,
    monthlyAmount: row.monthlyAmount,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function seedSupportLevels(tx: Tx, scope: StoreScope, now: Date) {
  await tx
    .insert(supportLevels)
    .values(
      SUPPORT_LEVEL_TEMPLATE.map((level) => ({
        id: newId("sup_", now),
        ...scope,
        key: level.key,
        rank: level.rank,
        labels: Object.fromEntries(Object.entries(level.text).map(([locale, text]) => [locale, text.name])),
        content: Object.fromEntries(
          Object.entries(level.text).map(([locale, text]) => [
            locale,
            { channels: text.channels, firstResponse: text.firstResponse, includes: text.includes },
          ]),
        ),
        monthlyAmount: level.rank === 0 ? 0 : null,
        createdAt: now,
        updatedAt: now,
      })),
    )
    .onConflictDoNothing();
}

function visible(principal: Pick<Principal, "vendorId" | "mode" | "apiKey" | "productIds">): SQL | undefined {
  const ids = principal.productIds;
  return and(
    eq(supportLevels.vendorId, principal.vendorId),
    eq(supportLevels.mode, principal.mode),
    ids ? inArray(supportLevels.productId, [...ids]) : undefined,
  );
}

async function ownedLevel(db: Db | Tx, principal: Principal, id: string, lock?: "update") {
  const query = db
    .select()
    .from(supportLevels)
    .where(and(visible(principal), eq(supportLevels.id, id)));
  const [row] = lock ? await query.for(lock) : await query;
  if (!row) {
    throw new AppError("not_found", defineMessage("support level not found"));
  }
  return row;
}

export async function listSupportLevels(
  deps: BaseDeps,
  principal: Principal,
  request: PageRequest & { productId?: string | undefined; archived?: "include" | "only" | undefined },
) {
  const window = await pageWindow(deps.db, request, "sup_");
  const rows = await deps.db
    .select()
    .from(supportLevels)
    .where(
      and(
        visible(principal),
        request.productId === undefined ? undefined : eq(supportLevels.productId, request.productId),
        archivedFilter(supportLevels.archivedAt, request.archived),
        afterPosition(window, LEVELS_ORDER),
      ),
    )
    .orderBy(...orderOf(LEVELS_ORDER))
    .limit(window.limit + 1);
  return toPage(rows, window, (row) => ({ key: row.createdAt, id: row.id }), supportLevelView);
}

export async function getSupportLevel(deps: BaseDeps, principal: Principal, id: string) {
  return supportLevelView(await ownedLevel(deps.db, principal, id));
}

const exists = () =>
  new AppError(
    "support_level_exists",
    defineMessage("a support level with this key already exists"),
    {},
    { setting: "slug" },
  );

async function assertLevelRules(
  tx: Tx,
  scope: StoreScope,
  level: { id: string | null; rank: number; monthlyAmount: number | null },
) {
  if (level.rank === 0 && level.monthlyAmount !== null && level.monthlyAmount !== 0) {
    throw new AppError(
      "invalid_request",
      defineMessage("monthlyAmount: the level of rank 0 is free"),
      {},
      { setting: "monthlyAmount" },
    );
  }
  const sameRank = await tx
    .select({ id: supportLevels.id })
    .from(supportLevels)
    .where(
      and(
        eq(supportLevels.vendorId, scope.vendorId),
        eq(supportLevels.productId, scope.productId),
        eq(supportLevels.mode, scope.mode),
        eq(supportLevels.rank, level.rank),
        isNull(supportLevels.archivedAt),
      ),
    );
  if (sameRank.some((row) => row.id !== level.id)) {
    throw new AppError(
      "invalid_request",
      defineMessage("rank: another support level already has this rank"),
      {},
      { setting: "rank" },
    );
  }
}

export interface SupportLevelInput {
  slug: string;
  rank: number;
  labels: Record<string, string>;
  content?: Record<string, unknown> | undefined;
  monthlyAmount?: number | null | undefined;
}

export async function createSupportLevel(
  deps: BaseDeps,
  principal: Principal,
  productId: string,
  input: SupportLevelInput,
) {
  const now = deps.now();
  return deps.db
    .transaction(async (tx) => {
      const scope = await writableProduct(tx, principal, productId);
      const max = (await readVendorSettings(tx, principal.vendorId, ["store.maxSupportLevelsPerProduct"]))[
        "store.maxSupportLevelsPerProduct"
      ];
      const [counted] = await tx
        .select({ total: count() })
        .from(supportLevels)
        .where(
          and(
            eq(supportLevels.vendorId, scope.vendorId),
            eq(supportLevels.productId, scope.productId),
            eq(supportLevels.mode, scope.mode),
            isNull(supportLevels.archivedAt),
          ),
        );
      if ((counted?.total ?? 0) >= max) {
        throw new AppError(
          "invalid_request",
          defineMessage("this product already has {limit} support levels in this mode"),
          { limit: max },
          { limit: max },
        );
      }
      const monthlyAmount = input.monthlyAmount ?? null;
      await assertLanguageCount(tx, { labels: input.labels, content: input.content });
      await assertLevelRules(tx, scope, { id: null, rank: input.rank, monthlyAmount });
      const [row] = await tx
        .insert(supportLevels)
        .values({
          id: newId("sup_", now),
          ...scope,
          key: input.slug,
          rank: input.rank,
          labels: input.labels,
          content: input.content ?? {},
          monthlyAmount,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      const created = row as SupportLevelRow;
      await recordForPrincipal(tx, principal, {
        action: "support_level.created",
        ...scope,
        at: now,
        data: { supportLevelId: created.id, slug: created.key },
      });
      return supportLevelView(created);
    })
    .catch((error: unknown) => {
      throw isUniqueViolation(error) ? exists() : error;
    });
}

export type SupportLevelPatch = Partial<Omit<SupportLevelInput, "slug">>;

export async function updateSupportLevel(deps: BaseDeps, principal: Principal, id: string, patch: SupportLevelPatch) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const before = await ownedLevel(tx, principal, id, "update");
    await assertLanguageCount(tx, { labels: patch.labels, content: patch.content });
    const scope = { vendorId: before.vendorId, productId: before.productId, mode: before.mode };
    const values = {
      rank: patch.rank ?? before.rank,
      labels: patch.labels ?? before.labels,
      content: patch.content ?? before.content,
      monthlyAmount: patch.monthlyAmount === undefined ? before.monthlyAmount : patch.monthlyAmount,
    };
    const changed = Object.entries(values)
      .filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key as keyof SupportLevelRow]))
      .map(([key]) => key);
    if (changed.length === 0) {
      return supportLevelView(before);
    }
    if (before.archivedAt === null) {
      await assertLevelRules(tx, scope, { id, rank: values.rank, monthlyAmount: values.monthlyAmount });
    }
    const [row] = await tx
      .update(supportLevels)
      .set({ ...values, updatedAt: now })
      .where(eq(supportLevels.id, id))
      .returning();
    await recordForPrincipal(tx, principal, {
      action: "support_level.updated",
      ...scope,
      at: now,
      data: { supportLevelId: id, changed },
    });
    return supportLevelView(row as SupportLevelRow);
  });
}

export async function setSupportLevelArchived(deps: BaseDeps, principal: Principal, id: string, archived: boolean) {
  const now = deps.now();
  return deps.db
    .transaction(async (tx) => {
      const before = await ownedLevel(tx, principal, id, "update");
      if ((before.archivedAt !== null) === archived) {
        return supportLevelView(before);
      }
      const scope = { vendorId: before.vendorId, productId: before.productId, mode: before.mode };
      if (archived) {
        if (before.rank === 0) {
          throw new AppError("invalid_request", defineMessage("the free level of rank 0 is always offered"));
        }
        const [included] = await tx
          .select({ planId: planStoreTerms.planId })
          .from(planStoreTerms)
          .where(
            and(
              eq(planStoreTerms.vendorId, scope.vendorId),
              eq(planStoreTerms.productId, scope.productId),
              eq(planStoreTerms.mode, scope.mode),
              eq(planStoreTerms.includedSupportLevel, before.key),
            ),
          )
          .limit(1);
        if (included) {
          throw new AppError("support_level_in_use", defineMessage("a plan includes this support level"));
        }
      } else {
        await writableProduct(tx, principal, before.productId);
        await assertLevelRules(tx, scope, { id, rank: before.rank, monthlyAmount: before.monthlyAmount });
      }
      const [row] = await tx
        .update(supportLevels)
        .set({ archivedAt: archived ? now : null, updatedAt: now })
        .where(eq(supportLevels.id, id))
        .returning();
      await recordForPrincipal(tx, principal, {
        action: archived ? "support_level.archived" : "support_level.updated",
        ...scope,
        at: now,
        data: archived ? { supportLevelId: id } : { supportLevelId: id, changed: ["unarchived"] },
      });
      return supportLevelView(row as SupportLevelRow);
    })
    .catch((error: unknown) => {
      throw isUniqueViolation(error) ? exists() : error;
    });
}
