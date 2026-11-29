import type { Db, Tx } from "@marquekey/db";
import { type AlertNotify, type AlertTarget, usageAlertRules, usageMeters } from "@marquekey/db/meters";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, eq, inArray, type SQL } from "drizzle-orm";
import { recordForPrincipal } from "../audit/audit.service.ts";
import type { Deps, Principal } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { ownedProduct } from "../infra/products.ts";
import { writableProduct } from "../prices/prices.scope.ts";

type RuleRow = typeof usageAlertRules.$inferSelect;

const RULES_ORDER: Keyset = { sort: usageAlertRules.createdAt, id: usageAlertRules.id, direction: "asc" };

export interface RuleInput {
  target: AlertTarget;
  key: string;
  thresholdPercent: number;
  notify: AlertNotify;
  enabled: boolean;
}

export function ruleView(row: RuleRow) {
  return {
    id: row.id,
    productId: row.productId,
    target: row.target,
    key: row.key,
    thresholdPercent: row.thresholdPercent,
    notify: row.notify,
    enabled: row.enabled,
    createdAt: row.createdAt.toISOString(),
  };
}

function visible(principal: Pick<Principal, "vendorId" | "mode" | "apiKey" | "productIds">): SQL | undefined {
  const ids = principal.productIds;
  return and(
    eq(usageAlertRules.vendorId, principal.vendorId),
    eq(usageAlertRules.mode, principal.mode),
    ids ? inArray(usageAlertRules.productId, [...ids]) : undefined,
  );
}

async function ownedRule(db: Db | Tx, principal: Principal, id: string, lock?: "update") {
  const query = db
    .select()
    .from(usageAlertRules)
    .where(and(visible(principal), eq(usageAlertRules.id, id)));
  const [row] = lock ? await query.for(lock) : await query;
  if (!row) {
    throw new AppError("not_found", defineMessage("alert rule not found"));
  }
  return row;
}

async function assertMeterExists(tx: Tx, scope: { vendorId: string; productId: string; mode: string }, key: string) {
  const [meter] = await tx
    .select({ id: usageMeters.id })
    .from(usageMeters)
    .where(
      and(
        eq(usageMeters.vendorId, scope.vendorId),
        eq(usageMeters.productId, scope.productId),
        eq(usageMeters.mode, scope.mode),
        eq(usageMeters.key, key),
        eq(usageMeters.status, "active"),
      ),
    );
  if (!meter) {
    throw new AppError(
      "invalid_request",
      defineMessage("there is no active meter with the key {key} in this product"),
      {
        key,
      },
    );
  }
}

export async function listRules(
  deps: Deps,
  principal: Principal,
  request: PageRequest & { productId?: string | undefined },
) {
  const window = await pageWindow(deps.db, request, "uar_");
  const rows = await deps.db
    .select()
    .from(usageAlertRules)
    .where(
      and(
        visible(principal),
        request.productId === undefined ? undefined : eq(usageAlertRules.productId, request.productId),
        afterPosition(window, RULES_ORDER),
      ),
    )
    .orderBy(...orderOf(RULES_ORDER))
    .limit(window.limit + 1);
  return toPage(rows, window, (row) => ({ key: row.createdAt, id: row.id }), ruleView);
}

export async function createRule(deps: Deps, principal: Principal, productId: string, input: RuleInput) {
  const now = deps.now();
  await ownedProduct(deps.db, principal, productId);
  return deps.db.transaction(async (tx) => {
    const scope = await writableProduct(tx, principal, productId);
    if (input.target === "meter") {
      await assertMeterExists(tx, scope, input.key);
    }
    const [row] = await tx
      .insert(usageAlertRules)
      .values({ id: newId("uar_", now), ...scope, ...input, createdAt: now })
      .returning();
    const created = row as RuleRow;
    await recordForPrincipal(tx, principal, {
      action: "usage_alert_rule.created",
      ...scope,
      at: now,
      data: {
        ruleId: created.id,
        target: created.target,
        key: created.key,
        thresholdPercent: created.thresholdPercent,
      },
    });
    return ruleView(created);
  });
}

export type RulePatch = Partial<Pick<RuleInput, "thresholdPercent" | "notify" | "enabled">>;

export async function updateRule(deps: Deps, principal: Principal, id: string, patch: RulePatch) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const before = await ownedRule(tx, principal, id, "update");
    const changes = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
    if (Object.keys(changes).length === 0) {
      return ruleView(before);
    }
    const [row] = await tx
      .update(usageAlertRules)
      .set(changes)
      .where(and(eq(usageAlertRules.vendorId, before.vendorId), eq(usageAlertRules.id, id)))
      .returning();
    await recordForPrincipal(tx, principal, {
      action: "usage_alert_rule.updated",
      vendorId: before.vendorId,
      productId: before.productId,
      mode: before.mode,
      at: now,
      data: { ruleId: id, changed: Object.keys(changes) },
    });
    return ruleView(row as RuleRow);
  });
}

export async function deleteRule(deps: Deps, principal: Principal, id: string) {
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    const before = await ownedRule(tx, principal, id, "update");
    await tx
      .delete(usageAlertRules)
      .where(and(eq(usageAlertRules.vendorId, before.vendorId), eq(usageAlertRules.id, id)));
    await recordForPrincipal(tx, principal, {
      action: "usage_alert_rule.deleted",
      vendorId: before.vendorId,
      productId: before.productId,
      mode: before.mode,
      at: now,
      data: { ruleId: id, target: before.target, key: before.key },
    });
  });
}
