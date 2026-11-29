import { createHmac } from "node:crypto";
import { modeSchema } from "@marquekey/contracts/primitives";
import { type WebhookEnvelope, webhookEnvelopeSchema } from "@marquekey/contracts/webhook";
import type { events } from "@marquekey/db/events";
import { DELIVERY_STATUS, webhookDeliveries, webhooks } from "@marquekey/db/webhooks";
import { addSeconds, numericDate } from "@marquekey/platform/time";
import { and, eq, sql } from "drizzle-orm";
import { planQuotaOf } from "../cloud-plans/cloud-plans.service.ts";
import { eventActionOf, eventOf } from "../events/events.service.ts";
import type { Deps } from "../infra/context.ts";
import { SecretUnavailableError } from "../infra/crypto.ts";
import { failureOf } from "../infra/errors.ts";
import { OutboundError } from "../infra/outbound-http.ts";
import { drainQueue, excludingVendors } from "../infra/queue.ts";
import { takeRate } from "../infra/rate-limit.ts";
import { readSettings, readVendorSettings } from "../infra/settings.ts";
import { emitNotice, modeOf } from "../notifications/notifications.service.ts";
import { webhookSecretAad } from "./webhooks.service.ts";

export const WEBHOOK_API_VERSION = "2026-10-21";

const DELIVERY_FAILURES = [
  "http_status",
  "address_not_allowed",
  "unreachable",
  "invalid_response",
  "secret_unavailable",
  "webhook_disabled",
  "event_missing",
  "internal_error",
] as const;
type DeliveryFailure = (typeof DELIVERY_FAILURES)[number];

type WebhookRow = typeof webhooks.$inferSelect;
type EventRow = typeof events.$inferSelect;
type DeliveryRow = typeof webhookDeliveries.$inferSelect;

export function signatureOf(secret: string, timestamp: number, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

export function signatureHeader(secrets: readonly string[], timestamp: number, body: string): string {
  return [`t=${timestamp}`, ...secrets.map((secret) => `v1=${signatureOf(secret, timestamp, body)}`)].join(",");
}

export function envelopeOf(event: EventRow, webhook: Pick<WebhookRow, "mode">): WebhookEnvelope {
  const ids = {
    ...(event.licenseId ? { licenseId: event.licenseId } : {}),
    ...(event.customerId ? { customerId: event.customerId } : {}),
  };
  return webhookEnvelopeSchema.parse({
    id: event.id,
    type: event.action,
    createdAt: event.at.toISOString(),
    mode: modeSchema.parse(event.mode ?? webhook.mode),
    ...(event.productId ? { productId: event.productId } : {}),
    data: { ...ids, ...event.data },
    apiVersion: WEBHOOK_API_VERSION,
  });
}

interface Claimed {
  vendorId: string;
  delivery: DeliveryRow;
  lockedUntil: Date;
}

async function claimNext(
  deps: Pick<Deps, "db" | "now">,
  holdSeconds: number,
  busyVendors: readonly string[],
): Promise<Claimed | null> {
  const now = deps.now();
  const lockedUntil = addSeconds(now, holdSeconds);
  const [claimed] = await deps.db.execute<{ id: string; vendor_id: string }>(sql`
    update webhook_deliveries
       set locked_until = ${lockedUntil.toISOString()}::timestamptz, attempts = attempts + 1
     where id = (
       select id from webhook_deliveries
        where status in (${DELIVERY_STATUS.pending}, ${DELIVERY_STATUS.failed})
          and webhook_id is not null
          and (next_attempt_at is null or next_attempt_at <= ${now.toISOString()}::timestamptz)
          and (locked_until is null or locked_until < ${now.toISOString()}::timestamptz)
          ${excludingVendors(busyVendors)}
        order by next_attempt_at nulls first, created_at
        limit 1
        for update skip locked)
    returning id, vendor_id`);
  if (!claimed) {
    return null;
  }
  const [delivery] = await deps.db
    .select()
    .from(webhookDeliveries)
    .where(and(eq(webhookDeliveries.vendorId, claimed.vendor_id), eq(webhookDeliveries.id, claimed.id)));
  return delivery ? { vendorId: delivery.vendorId, delivery, lockedUntil } : null;
}

function ownedBy(claim: Claimed) {
  return and(
    eq(webhookDeliveries.vendorId, claim.delivery.vendorId),
    eq(webhookDeliveries.mode, claim.delivery.mode),
    eq(webhookDeliveries.id, claim.delivery.id),
    eq(webhookDeliveries.lockedUntil, claim.lockedUntil),
  );
}

interface Outcome {
  code: number | null;
  error: DeliveryFailure | null;
}

async function attempt(deps: Deps, webhook: WebhookRow, event: EventRow, delivery: DeliveryRow): Promise<Outcome> {
  const settings = await readSettings(deps.db, ["webhooks.timeoutSeconds", "webhooks.allowPrivateTargets"]);
  const scope = { vendorId: webhook.vendorId };
  try {
    const secrets = [await deps.secrets.open(deps.db, scope, webhook.secretEnc, webhookSecretAad(webhook))];
    if (webhook.previousSecretEnc && webhook.previousSecretUntil && webhook.previousSecretUntil > deps.now()) {
      secrets.push(await deps.secrets.open(deps.db, scope, webhook.previousSecretEnc, webhookSecretAad(webhook, true)));
    }
    const body = JSON.stringify(envelopeOf(event, webhook));
    const response = await deps.outbound.fetch(webhook.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "marquekey-event": event.action,
        "marquekey-delivery": delivery.id,
        "marquekey-signature": signatureHeader(secrets, numericDate(deps.now()), body),
      },
      body,
      redirect: "manual",
      timeoutMs: settings["webhooks.timeoutSeconds"] * 1000,
      allowPrivate: settings["webhooks.allowPrivateTargets"],
      allowHttp: settings["webhooks.allowPrivateTargets"],
    });
    const isOk = response.status >= 200 && response.status < 300;
    return { code: response.status, error: isOk ? null : "http_status" };
  } catch (error) {
    if (error instanceof OutboundError) {
      return { code: null, error: error.code };
    }
    if (error instanceof SecretUnavailableError) {
      return { code: null, error: "secret_unavailable" };
    }
    deps.log("webhooks.attempt_failed", { deliveryId: delivery.id, ...failureOf(error) });
    return { code: null, error: "internal_error" };
  }
}

async function settle(deps: Deps, claim: Claimed, webhook: WebhookRow, outcome: Outcome) {
  const at = deps.now();
  const { delivery } = claim;
  if (outcome.error === null) {
    await deps.db
      .update(webhookDeliveries)
      .set({
        status: DELIVERY_STATUS.delivered,
        lastResponseCode: outcome.code,
        lastError: null,
        nextAttemptAt: null,
        deliveredAt: at,
        lockedUntil: null,
      })
      .where(ownedBy(claim));
    return;
  }
  const vendor = await readVendorSettings(deps.db, delivery.vendorId, ["webhooks.retryWindowSeconds"]);
  const timing = await readSettings(deps.db, ["webhooks.backoffBaseSeconds", "webhooks.backoffMaxSeconds"]);
  const backoff = Math.min(
    timing["webhooks.backoffBaseSeconds"] * 2 ** Math.max(0, delivery.attempts - 1),
    timing["webhooks.backoffMaxSeconds"],
  );
  const next = addSeconds(at, backoff);
  const windowEnd = addSeconds(delivery.retryWindowAt, vendor["webhooks.retryWindowSeconds"]);
  const isLast = next > windowEnd;
  await deps.db.transaction(async (tx) => {
    const [updated] = await tx
      .update(webhookDeliveries)
      .set({
        status: isLast ? DELIVERY_STATUS.dead : DELIVERY_STATUS.failed,
        lastResponseCode: outcome.code,
        lastError: outcome.error,
        nextAttemptAt: isLast ? null : next,
        lockedUntil: null,
      })
      .where(ownedBy(claim))
      .returning({ id: webhookDeliveries.id });
    if (!updated || !isLast) {
      return;
    }
    const action = await eventActionOf(tx, delivery);
    const host = new URL(webhook.url).host;
    await emitNotice(tx, {
      type: "webhook.delivery_failed",
      vendorId: delivery.vendorId,
      resellerId: webhook.resellerId,
      mode: modeOf(delivery.mode),
      subject: { type: "webhook", ref: webhook.id, name: host },
      data: {
        webhookId: webhook.id,
        deliveryId: delivery.id,
        eventAction: action ?? "",
        host,
        attempts: delivery.attempts,
        status: outcome.code,
      },
      dedupeKey: `delivery:${delivery.id}:${delivery.retryWindowAt.getTime()}`,
      at,
    });
  });
}

async function deliver(deps: Deps, claim: Claimed) {
  const { delivery } = claim;
  const webhookId = delivery.webhookId ?? "";
  const [webhook] = await deps.db
    .select()
    .from(webhooks)
    .where(and(eq(webhooks.vendorId, delivery.vendorId), eq(webhooks.mode, delivery.mode), eq(webhooks.id, webhookId)));
  const event = await eventOf(deps.db, delivery);
  const giveUp = (reason: DeliveryFailure) =>
    deps.db
      .update(webhookDeliveries)
      .set({ status: DELIVERY_STATUS.dead, lastError: reason, nextAttemptAt: null, lockedUntil: null })
      .where(ownedBy(claim));
  if (!webhook || !event) {
    await giveUp("event_missing");
    return;
  }
  if (!webhook.active) {
    await giveUp("webhook_disabled");
    return;
  }
  const now = deps.now();
  const perMinute = await planQuotaOf(deps.db, delivery.vendorId, "quotas.webhookDeliveriesPerMinute", now);
  const wait =
    perMinute === null
      ? null
      : await takeRate(deps.db, `webhooks:vendor:${delivery.vendorId}`, { max: perMinute, seconds: 60 }, now);
  if (wait !== null) {
    await deps.db
      .update(webhookDeliveries)
      .set({
        attempts: sql`${webhookDeliveries.attempts} - 1`,
        nextAttemptAt: addSeconds(now, wait),
        lockedUntil: null,
      })
      .where(ownedBy(claim));
    return;
  }
  await settle(deps, claim, webhook, await attempt(deps, webhook, event, delivery));
}

export async function sweepWebhooks(deps: Deps): Promise<number> {
  const settings = await readSettings(deps.db, [
    "webhooks.batchSize",
    "webhooks.maxPerVendorPerSweep",
    "webhooks.lockSeconds",
    "webhooks.timeoutSeconds",
  ]);
  const holdSeconds = settings["webhooks.timeoutSeconds"] + settings["webhooks.lockSeconds"];
  return drainQueue({
    slots: settings["webhooks.batchSize"],
    perVendor: settings["webhooks.maxPerVendorPerSweep"],
    claim: (busyVendors) => claimNext(deps, holdSeconds, busyVendors),
    run: (claim) => deliver(deps, claim),
    onFailure: (claim, error) =>
      deps.log("webhooks.deliver_failed", { deliveryId: claim.delivery.id, ...failureOf(error) }),
  });
}
