import { chatIntegrations, chatMessages } from "@marquekey/db/chat-integrations";
import { notificationEvents } from "@marquekey/db/notifications";
import { addSeconds } from "@marquekey/platform/time";
import { and, eq, sql } from "drizzle-orm";
import type { Deps, Tx } from "../infra/context.ts";
import { failureOf } from "../infra/errors.ts";
import { drainQueue } from "../infra/queue.ts";
import { readSettings } from "../infra/settings.ts";
import { emitNotice, modeOf } from "../notifications/notifications.service.ts";
import { contentOf } from "./chat-integrations.message.ts";
import type { ChatOutcome } from "./chat-integrations.providers.ts";
import { sendChat } from "./chat-integrations.send.ts";

type MessageRow = typeof chatMessages.$inferSelect;

interface Claimed {
  vendorId: string;
  message: MessageRow;
  lockedUntil: Date;
}

async function claimNext(deps: Pick<Deps, "db" | "now">, holdSeconds: number): Promise<Claimed | null> {
  const now = deps.now();
  const lockedUntil = addSeconds(now, holdSeconds);
  const [claimed] = await deps.db.execute<{ id: string; vendor_id: string }>(sql`
    update chat_messages
       set locked_until = ${lockedUntil.toISOString()}::timestamptz, attempts = attempts + 1
     where id = (
       select id from chat_messages
        where status = 'pending'
          and next_attempt_at <= ${now.toISOString()}::timestamptz
          and (locked_until is null or locked_until < ${now.toISOString()}::timestamptz)
        order by next_attempt_at, created_at
        limit 1
        for update skip locked)
    returning id, vendor_id`);
  if (!claimed) {
    return null;
  }
  const [message] = await deps.db
    .select()
    .from(chatMessages)
    .where(and(eq(chatMessages.vendorId, claimed.vendor_id), eq(chatMessages.id, claimed.id)));
  return message ? { vendorId: message.vendorId, message, lockedUntil } : null;
}

function ownedBy(claim: Claimed) {
  return and(
    eq(chatMessages.vendorId, claim.message.vendorId),
    eq(chatMessages.id, claim.message.id),
    eq(chatMessages.lockedUntil, claim.lockedUntil),
  );
}

async function giveUp(deps: Deps, claim: Claimed, reason: string) {
  await deps.db
    .update(chatMessages)
    .set({ status: "dead", lastError: reason, lockedUntil: null })
    .where(ownedBy(claim));
}

export async function breakIntegration(
  tx: Tx,
  integration: typeof chatIntegrations.$inferSelect,
  outcome: Extract<ChatOutcome, { kind: "broken" }>,
  at: Date,
) {
  const [updated] = await tx
    .update(chatIntegrations)
    .set({ errorCode: outcome.code, errorAt: at })
    .where(
      and(
        eq(chatIntegrations.vendorId, integration.vendorId),
        eq(chatIntegrations.mode, integration.mode),
        eq(chatIntegrations.id, integration.id),
        eq(chatIntegrations.urlEnc, integration.urlEnc),
        sql`${chatIntegrations.errorCode} is null`,
      ),
    )
    .returning({ id: chatIntegrations.id });
  if (!updated) {
    return;
  }
  await emitNotice(tx, {
    type: "chat.integration_failed",
    vendorId: integration.vendorId,
    resellerId: null,
    mode: modeOf(integration.mode),
    subject: { type: "chat_integration", ref: integration.id, name: integration.name },
    data: { integrationId: integration.id, provider: integration.provider, reason: outcome.code },
    dedupeKey: `chat.integration_failed:${integration.id}:${at.getTime()}`,
    at,
  });
}

async function settle(
  deps: Deps,
  claim: Claimed,
  integration: typeof chatIntegrations.$inferSelect,
  outcome: ChatOutcome,
) {
  const at = deps.now();
  const { message } = claim;
  if (outcome.kind === "sent") {
    await deps.db.transaction(async (tx) => {
      await tx
        .update(chatMessages)
        .set({ status: "sent", sentAt: at, lastError: null, lockedUntil: null })
        .where(ownedBy(claim));
      await tx
        .update(chatIntegrations)
        .set({ lastSentAt: at })
        .where(and(eq(chatIntegrations.vendorId, integration.vendorId), eq(chatIntegrations.id, integration.id)));
    });
    return;
  }
  if (outcome.kind === "rejected") {
    await giveUp(deps, claim, outcome.detail);
    return;
  }
  if (outcome.kind === "broken") {
    await giveUp(deps, claim, outcome.code);
    await deps.db.transaction((tx) => breakIntegration(tx, integration, outcome, at));
    return;
  }
  const settings = await readSettings(deps.db, [
    "chat.maxAttempts",
    "chat.backoffBaseSeconds",
    "chat.backoffMaxSeconds",
    "chat.messageMaxAgeSeconds",
  ]);
  const backoff = Math.min(
    settings["chat.backoffBaseSeconds"] * 2 ** Math.max(0, message.attempts - 1),
    settings["chat.backoffMaxSeconds"],
  );
  const next = addSeconds(at, outcome.retryAfterSeconds ?? backoff);
  const isLast =
    message.attempts >= settings["chat.maxAttempts"] ||
    next > addSeconds(message.createdAt, settings["chat.messageMaxAgeSeconds"]);
  await deps.db
    .update(chatMessages)
    .set(
      isLast
        ? { status: "dead", lastError: outcome.detail, lockedUntil: null }
        : { nextAttemptAt: next, lastError: outcome.detail, lockedUntil: null },
    )
    .where(ownedBy(claim));
}

async function deliver(deps: Deps, claim: Claimed) {
  const { message } = claim;
  const [integration] = await deps.db
    .select()
    .from(chatIntegrations)
    .where(and(eq(chatIntegrations.vendorId, message.vendorId), eq(chatIntegrations.id, message.chatIntegrationId)));
  if (!integration?.isEnabled) {
    await giveUp(deps, claim, "integration_disabled");
    return;
  }
  if (integration.errorCode !== null) {
    await giveUp(deps, claim, integration.errorCode);
    return;
  }
  const [event] = await deps.db
    .select()
    .from(notificationEvents)
    .where(
      and(eq(notificationEvents.vendorId, message.vendorId), eq(notificationEvents.id, message.notificationEventId)),
    );
  if (!event) {
    await giveUp(deps, claim, "event_missing");
    return;
  }
  await settle(deps, claim, integration, await sendChat(deps, integration, await contentOf(deps.db, event)));
}

export async function sweepChatMessages(deps: Deps): Promise<number> {
  const settings = await readSettings(deps.db, ["chat.batchSize", "chat.lockSeconds", "chat.timeoutSeconds"]);
  const holdSeconds = settings["chat.timeoutSeconds"] + settings["chat.lockSeconds"];
  return drainQueue({
    slots: settings["chat.batchSize"],
    perVendor: settings["chat.batchSize"],
    claim: () => claimNext(deps, holdSeconds),
    run: (claim) => deliver(deps, claim),
    onFailure: (claim, error) => deps.log("chat.deliver_failed", { messageId: claim.message.id, ...failureOf(error) }),
  });
}
