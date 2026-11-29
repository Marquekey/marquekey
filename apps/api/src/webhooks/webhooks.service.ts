import { modeSchema } from "@marquekey/contracts/primitives";
import { events } from "@marquekey/db/events";
import { productModes } from "@marquekey/db/products";
import { resellers } from "@marquekey/db/resellers";
import { DELIVERY_STATUS, webhookDeliveries, webhooks } from "@marquekey/db/webhooks";
import { defineMessage } from "@marquekey/i18n";
import { EVENTS } from "@marquekey/platform/events";
import { newId } from "@marquekey/platform/ids";
import { generateSecret } from "@marquekey/platform/secrets";
import { addSeconds } from "@marquekey/platform/time";
import { and, count, eq, inArray, type SQL, sql } from "drizzle-orm";
import { recordForPrincipal } from "../audit/audit.service.ts";
import { eventActionOf, sameEvent } from "../events/events.service.ts";
import type { BaseDeps, Deps, Principal, Tx } from "../infra/context.ts";
import { AppError, notFound } from "../infra/errors.ts";
import { OutboundError } from "../infra/outbound-http.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { resellerMatches } from "../infra/scope.ts";
import { instanceSetting, readVendorSettings, vendorSetting } from "../infra/settings.ts";

const WEBHOOKS_ORDER: Keyset = { sort: webhooks.createdAt, id: webhooks.id, direction: "desc" };
const DELIVERIES_ORDER: Keyset = { sort: webhookDeliveries.createdAt, id: webhookDeliveries.id, direction: "desc" };

export const WEBHOOKS_CHANNEL = "webhooks";
const WEBHOOK_NOT_FOUND = defineMessage("webhook not found");
const DELIVERY_NOT_FOUND = defineMessage("delivery not found");

export const WEBHOOK_EVENTS = Object.entries(EVENTS)
  .filter(([, entry]) => entry.webhook)
  .map(([name]) => name)
  .sort() as [string, ...string[]];

type WebhookRow = typeof webhooks.$inferSelect;

export function webhookSecretAad(row: Pick<WebhookRow, "id" | "vendorId" | "mode">, previous = false): string {
  return `webhooks:${row.vendorId}:${row.mode}:${row.id}${previous ? ":previous" : ""}`;
}

export function webhookView(row: WebhookRow, now: Date) {
  const hasPrevious = row.previousSecretUntil !== null && row.previousSecretUntil > now;
  return {
    id: row.id,
    mode: modeSchema.parse(row.mode),
    url: row.url,
    events: row.events,
    productIds: row.productIds,
    active: row.active,
    dualSigningUntil: hasPrevious ? (row.previousSecretUntil?.toISOString() ?? null) : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function visibleWebhooks(principal: Principal): SQL | undefined {
  const ids = principal.productIds;
  return and(
    eq(webhooks.vendorId, principal.vendorId),
    eq(webhooks.mode, principal.mode),
    resellerMatches(webhooks.resellerId, principal),
    ids
      ? sql`${webhooks.productIds} <@ ${sql`array[${sql.join(
          ids.map((id) => sql`${id}`),
          sql`, `,
        )}]::text[]`}`
      : undefined,
  );
}

export async function ownedWebhook(
  db: BaseDeps["db"],
  principal: Principal,
  id: string,
  lock?: "update",
): Promise<WebhookRow> {
  const query = db
    .select()
    .from(webhooks)
    .where(and(visibleWebhooks(principal), eq(webhooks.id, id)));
  const [row] = lock ? await query.for(lock) : await query;
  if (!row) {
    throw new AppError("not_found", WEBHOOK_NOT_FOUND);
  }
  return row;
}

export async function assertWebhookUrl(deps: Deps, input: string): Promise<string> {
  const reason = (detail: string) =>
    new AppError("webhook_url_invalid", defineMessage("url: {reason}"), { reason: detail }, { setting: "url" });
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw reason("it is not a URL");
  }
  if (url.username !== "" || url.password !== "") {
    throw reason("it must not carry credentials");
  }
  if (url.hash !== "") {
    throw reason("it must not have a fragment");
  }
  const allowPrivate = await instanceSetting(deps.db, "webhooks.allowPrivateTargets");
  try {
    await deps.outbound.checkTarget(url, { allowPrivate, allowHttp: allowPrivate });
  } catch (error) {
    if (error instanceof OutboundError) {
      throw reason(error.message);
    }
    throw error;
  }
  return url.toString();
}

export async function assertProductsOfMode(tx: BaseDeps["db"], principal: Principal, productIds: string[]) {
  const found = await tx
    .select({ id: productModes.productId })
    .from(productModes)
    .where(
      and(
        eq(productModes.vendorId, principal.vendorId),
        eq(productModes.mode, principal.mode),
        inArray(productModes.productId, productIds),
      ),
    );
  if (found.length !== new Set(productIds).size) {
    throw notFound("product");
  }
}

export async function resellerProduct(tx: Tx, principal: Principal): Promise<string | null> {
  if (principal.resellerId === null) {
    return null;
  }
  const [reseller] = await tx
    .select({ productId: resellers.productId })
    .from(resellers)
    .where(
      and(
        eq(resellers.vendorId, principal.vendorId),
        eq(resellers.mode, principal.mode),
        eq(resellers.id, principal.resellerId),
      ),
    );
  if (!reseller) {
    throw notFound("product");
  }
  return reseller.productId;
}

function newSigningSecret(): string {
  return generateSecret("mk_whsec_");
}

export async function listWebhooks(deps: BaseDeps, principal: Principal, request: PageRequest) {
  const window = await pageWindow(deps.db, request, "wh_");
  const rows = await deps.db
    .select()
    .from(webhooks)
    .where(and(visibleWebhooks(principal), afterPosition(window, WEBHOOKS_ORDER)))
    .orderBy(...orderOf(WEBHOOKS_ORDER))
    .limit(window.limit + 1);
  const now = deps.now();
  return toPage(
    rows,
    window,
    (row) => ({ key: row.createdAt, id: row.id }),
    (row) => webhookView(row, now),
  );
}

export async function getWebhook(deps: BaseDeps, principal: Principal, id: string) {
  return webhookView(await ownedWebhook(deps.db, principal, id), deps.now());
}

export interface WebhookInput {
  url: string;
  events: string[];
  productIds?: string[] | undefined;
}

export async function createWebhook(deps: Deps, principal: Principal, input: WebhookInput) {
  const url = await assertWebhookUrl(deps, input.url);
  const now = deps.now();
  const id = newId("wh_", now);
  const signingSecret = newSigningSecret();
  const secretEnc = await deps.secrets.seal(
    deps.db,
    { vendorId: principal.vendorId },
    signingSecret,
    webhookSecretAad({ id, vendorId: principal.vendorId, mode: principal.mode }),
  );
  const row = await deps.db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`webhooks:${principal.vendorId}:${principal.mode}`}))`,
    );
    const limit = await vendorSetting(tx, principal.vendorId, "webhooks.maxPerMode");
    const [counted] = await tx
      .select({ total: count() })
      .from(webhooks)
      .where(
        and(
          eq(webhooks.vendorId, principal.vendorId),
          eq(webhooks.mode, principal.mode),
          resellerMatches(webhooks.resellerId, principal),
        ),
      );
    if ((counted?.total ?? 0) >= limit) {
      throw new AppError("webhook_limit_reached", defineMessage("this mode already has {limit} webhooks"), { limit });
    }
    const resellerProductId = await resellerProduct(tx, principal);
    const restricted = principal.productIds;
    const productIds = resellerProductId ? [resellerProductId] : [...new Set(input.productIds ?? restricted ?? [])];
    if (resellerProductId && input.productIds?.some((product) => product !== resellerProductId)) {
      throw notFound("product");
    }
    if (productIds.length > 0) {
      await assertProductsOfMode(tx, principal, productIds);
    }
    if (restricted && !productIds.every((product) => restricted.includes(product))) {
      throw notFound("product");
    }
    const [created] = await tx
      .insert(webhooks)
      .values({
        id,
        vendorId: principal.vendorId,
        mode: principal.mode,
        url,
        secretEnc,
        events: [...new Set(input.events)],
        productIds: productIds.length > 0 ? productIds : null,
        resellerId: principal.resellerId,
        resellerProductId,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (!created) {
      throw new Error("the webhook was not created");
    }
    await recordForPrincipal(tx, principal, {
      action: "webhook.created",
      vendorId: principal.vendorId,
      mode: principal.mode,
      at: now,
      data: { webhookId: id, mode: principal.mode, events: created.events },
    });
    return created;
  });
  return { webhook: webhookView(row, now), signingSecret };
}

export interface WebhookPatch {
  url?: string | undefined;
  events?: string[] | undefined;
  active?: boolean | undefined;
}

export async function updateWebhook(deps: Deps, principal: Principal, id: string, patch: WebhookPatch) {
  const url = patch.url === undefined ? undefined : await assertWebhookUrl(deps, patch.url);
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const before = await ownedWebhook(tx, principal, id, "update");
    const values = {
      url: url ?? before.url,
      events: patch.events ? [...new Set(patch.events)] : before.events,
      active: patch.active ?? before.active,
      updatedAt: now,
    };
    await tx
      .update(webhooks)
      .set(values)
      .where(and(eq(webhooks.vendorId, before.vendorId), eq(webhooks.mode, before.mode), eq(webhooks.id, id)));
    await recordForPrincipal(tx, principal, {
      action: "webhook.updated",
      vendorId: principal.vendorId,
      mode: principal.mode,
      at: now,
      data: {
        webhookId: id,
        mode: principal.mode,
        changed: [
          ...(url === undefined ? [] : ["url"]),
          ...(patch.events ? ["events"] : []),
          ...(patch.active === undefined ? [] : ["active"]),
        ],
      },
    });
    return webhookView({ ...before, ...values }, now);
  });
}

export async function deleteWebhook(deps: BaseDeps, principal: Principal, id: string) {
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    const row = await ownedWebhook(tx, principal, id, "update");
    await tx
      .delete(webhooks)
      .where(and(eq(webhooks.vendorId, row.vendorId), eq(webhooks.mode, row.mode), eq(webhooks.id, id)));
    await recordForPrincipal(tx, principal, {
      action: "webhook.deleted",
      vendorId: principal.vendorId,
      mode: principal.mode,
      at: now,
      data: { webhookId: id, mode: principal.mode },
    });
  });
}

export async function rotateWebhookSecret(deps: Deps, principal: Principal, id: string) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const before = await ownedWebhook(tx, principal, id, "update");
    const scope = { vendorId: before.vendorId };
    const current = await deps.secrets.open(tx, scope, before.secretEnc, webhookSecretAad(before));
    const overlap = (await readVendorSettings(tx, before.vendorId, ["webhooks.secretOverlapSeconds"]))[
      "webhooks.secretOverlapSeconds"
    ];
    const signingSecret = newSigningSecret();
    const values = {
      secretEnc: await deps.secrets.seal(tx, scope, signingSecret, webhookSecretAad(before)),
      previousSecretEnc: await deps.secrets.seal(tx, scope, current, webhookSecretAad(before, true)),
      previousSecretUntil: addSeconds(now, overlap),
      updatedAt: now,
    };
    await tx
      .update(webhooks)
      .set(values)
      .where(and(eq(webhooks.vendorId, before.vendorId), eq(webhooks.mode, before.mode), eq(webhooks.id, id)));
    await recordForPrincipal(tx, principal, {
      action: "webhook.secret_rotated",
      vendorId: principal.vendorId,
      mode: principal.mode,
      at: now,
      data: { webhookId: id, mode: principal.mode },
    });
    return { webhook: webhookView({ ...before, ...values }, now), signingSecret };
  });
}

type DeliveryRow = typeof webhookDeliveries.$inferSelect;

function deliveryView(row: DeliveryRow, webhookId: string, eventAction: string | null) {
  return {
    id: row.id,
    webhookId,
    eventId: row.eventId,
    eventAction,
    status: row.status,
    attempts: row.attempts,
    lastResponseCode: row.lastResponseCode,
    lastError: row.lastError,
    nextAttemptAt: row.nextAttemptAt?.toISOString() ?? null,
    deliveredAt: row.deliveredAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listDeliveries(deps: BaseDeps, principal: Principal, webhookId: string, request: PageRequest) {
  const webhook = await ownedWebhook(deps.db, principal, webhookId);
  const window = await pageWindow(deps.db, request, "whd_");
  const rows = await deps.db
    .select({ delivery: webhookDeliveries, action: events.action })
    .from(webhookDeliveries)
    .leftJoin(events, sameEvent(webhookDeliveries))
    .where(
      and(
        eq(webhookDeliveries.vendorId, webhook.vendorId),
        eq(webhookDeliveries.mode, webhook.mode),
        eq(webhookDeliveries.webhookId, webhook.id),
        afterPosition(window, DELIVERIES_ORDER),
      ),
    )
    .orderBy(...orderOf(DELIVERIES_ORDER))
    .limit(window.limit + 1);
  return toPage(
    rows,
    window,
    (row) => ({ key: row.delivery.createdAt, id: row.delivery.id }),
    (row) => deliveryView(row.delivery, webhook.id, row.action),
  );
}

export async function retryDelivery(deps: BaseDeps, principal: Principal, id: string) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const [found] = await tx
      .select({ delivery: webhookDeliveries, webhookId: webhooks.id })
      .from(webhookDeliveries)
      .innerJoin(
        webhooks,
        and(
          eq(webhooks.vendorId, webhookDeliveries.vendorId),
          eq(webhooks.mode, webhookDeliveries.mode),
          eq(webhooks.id, webhookDeliveries.webhookId),
        ),
      )
      .where(and(visibleWebhooks(principal), eq(webhookDeliveries.id, id)))
      .for("update", { of: webhookDeliveries });
    if (!found) {
      throw new AppError("not_found", DELIVERY_NOT_FOUND);
    }
    const { delivery } = found;
    const isInFlight = delivery.status === DELIVERY_STATUS.pending || delivery.status === DELIVERY_STATUS.failed;
    if (isInFlight) {
      throw new AppError(
        "webhook_delivery_pending",
        defineMessage("this delivery is still being retried; wait for it to finish"),
      );
    }
    const reset = {
      status: DELIVERY_STATUS.pending,
      attempts: 0,
      nextAttemptAt: null,
      lockedUntil: null,
      deliveredAt: null,
      lastError: null,
      lastResponseCode: null,
      retryWindowAt: now,
    };
    await tx
      .update(webhookDeliveries)
      .set(reset)
      .where(
        and(
          eq(webhookDeliveries.vendorId, delivery.vendorId),
          eq(webhookDeliveries.mode, delivery.mode),
          eq(webhookDeliveries.id, id),
        ),
      );
    const updated = { ...delivery, ...reset };
    await recordForPrincipal(tx, principal, {
      action: "webhook.delivery_retried",
      vendorId: principal.vendorId,
      mode: principal.mode,
      at: now,
      data: { webhookId: updated.webhookId, deliveryId: id, mode: principal.mode },
    });
    await tx.execute(sql`select pg_notify(${WEBHOOKS_CHANNEL}, '')`);
    return deliveryView(updated, found.webhookId, await eventActionOf(tx, updated));
  });
}
