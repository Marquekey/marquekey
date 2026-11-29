import { modeSchema } from "@marquekey/contracts/primitives";
import { type ChatProvider, chatIntegrations, chatMessages } from "@marquekey/db/chat-integrations";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, arrayContains, count, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { recordForPrincipal } from "../audit/audit.service.ts";
import type { BaseDeps, Deps, Principal, Tx } from "../infra/context.ts";
import { AppError, isUniqueViolation } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { instanceSetting, vendorSetting } from "../infra/settings.ts";
import { eligibilityOf, noticeRoleOf } from "../notifications/notifications.audience.ts";
import { noticeEntry } from "../notifications/notifications.catalog.ts";
import { breakIntegration } from "./chat-integrations.deliver.ts";
import { type ChatContent, PROVIDERS } from "./chat-integrations.providers.ts";
import { chatUrlAad, sendChat } from "./chat-integrations.send.ts";

const ORDER: Keyset = { sort: chatIntegrations.createdAt, id: chatIntegrations.id, direction: "desc" };
const NOT_FOUND = defineMessage("chat integration not found");

type IntegrationRow = typeof chatIntegrations.$inferSelect;

export function chatIntegrationView(row: IntegrationRow) {
  return {
    id: row.id,
    mode: modeSchema.parse(row.mode),
    provider: row.provider,
    name: row.name,
    isEnabled: row.isEnabled,
    urlHost: row.urlHost,
    eventTypes: row.eventTypes,
    errorCode: row.errorCode,
    errorAt: row.errorAt?.toISOString() ?? null,
    lastSentAt: row.lastSentAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function scoped(principal: Principal) {
  return and(eq(chatIntegrations.vendorId, principal.vendorId), eq(chatIntegrations.mode, principal.mode));
}

async function ownedIntegration(
  db: BaseDeps["db"],
  principal: Principal,
  id: string,
  lock?: "update",
): Promise<IntegrationRow> {
  const query = db
    .select()
    .from(chatIntegrations)
    .where(and(scoped(principal), eq(chatIntegrations.id, id)));
  const [row] = lock ? await query.for(lock) : await query;
  if (!row) {
    throw new AppError("not_found", NOT_FOUND);
  }
  return row;
}

async function assertChatUrl(
  db: BaseDeps["db"] | Tx,
  provider: ChatProvider,
  input: string,
): Promise<{ url: string; host: string }> {
  const reason = (detail: string) =>
    new AppError("chat_url_invalid", defineMessage("url: {reason}"), { reason: detail }, { setting: "url" });
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw reason("it is not a URL");
  }
  if (url.username !== "" || url.password !== "") {
    throw reason("it must not carry credentials");
  }
  const allowPrivate = await instanceSetting(db, "webhooks.allowPrivateTargets");
  if (!allowPrivate) {
    if (url.protocol !== "https:") {
      throw reason("it must use https");
    }
    const target = PROVIDERS[provider];
    if (!target.hostAllowed(url.hostname) || !target.pathAllowed(url.pathname)) {
      throw reason("it is not an incoming webhook address of this provider");
    }
  }
  return { url: url.toString(), host: url.host };
}

function assertEventTypes(principal: Principal, types: readonly string[], kept: readonly string[] = []): string[] {
  const role = noticeRoleOf(principal);
  const refused: string[] = [];
  for (const type of types) {
    const entry = noticeEntry(type);
    if (!entry || entry.audience.kind === "operator") {
      throw new AppError(
        "invalid_request",
        defineMessage("eventTypes: {type} is not a notification type"),
        { type },
        { setting: "eventTypes" },
      );
    }
    if (!kept.includes(type) && !eligibilityOf(entry, { role, isInstanceOperator: false }).isEligible) {
      refused.push(type);
    }
  }
  if (refused.length > 0) {
    throw new AppError(
      "forbidden",
      defineMessage("eventTypes: your role does not receive {types}"),
      { types: refused.join(", ") },
      { setting: "eventTypes" },
    );
  }
  return [...new Set(types)];
}

export async function listChatIntegrations(deps: BaseDeps, principal: Principal, request: PageRequest) {
  const window = await pageWindow(deps.db, request, "chi_");
  const rows = await deps.db
    .select()
    .from(chatIntegrations)
    .where(and(scoped(principal), afterPosition(window, ORDER)))
    .orderBy(...orderOf(ORDER))
    .limit(window.limit + 1);
  return toPage(rows, window, (row) => ({ key: row.createdAt, id: row.id }), chatIntegrationView);
}

export async function getChatIntegration(deps: BaseDeps, principal: Principal, id: string) {
  return chatIntegrationView(await ownedIntegration(deps.db, principal, id));
}

export interface ChatIntegrationInput {
  provider: ChatProvider;
  name: string;
  url: string;
  eventTypes: string[];
}

function nameTaken() {
  return new AppError(
    "chat_name_taken",
    defineMessage("this mode already has an integration named like that"),
    {},
    { setting: "name" },
  );
}

export async function createChatIntegration(deps: Deps, principal: Principal, input: ChatIntegrationInput) {
  const { url, host } = await assertChatUrl(deps.db, input.provider, input.url);
  const eventTypes = assertEventTypes(principal, input.eventTypes);
  const now = deps.now();
  const id = newId("chi_", now);
  const urlEnc = await deps.secrets.seal(
    deps.db,
    { vendorId: principal.vendorId },
    url,
    chatUrlAad({ id, vendorId: principal.vendorId, mode: principal.mode }),
  );
  try {
    return await deps.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`chat:${principal.vendorId}:${principal.mode}`}))`);
      const limit = await vendorSetting(tx, principal.vendorId, "chat.maxPerMode");
      const [counted] = await tx.select({ total: count() }).from(chatIntegrations).where(scoped(principal));
      if ((counted?.total ?? 0) >= limit) {
        throw new AppError("chat_limit_reached", defineMessage("this mode already has {limit} chat integrations"), {
          limit,
        });
      }
      const [created] = await tx
        .insert(chatIntegrations)
        .values({
          id,
          vendorId: principal.vendorId,
          mode: principal.mode,
          provider: input.provider,
          name: input.name,
          urlEnc,
          urlHost: host,
          eventTypes,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      if (!created) {
        throw new Error("the chat integration was not created");
      }
      await recordForPrincipal(tx, principal, {
        action: "chat_integration.created",
        vendorId: principal.vendorId,
        mode: principal.mode,
        at: now,
        data: { integrationId: id, provider: input.provider, mode: principal.mode },
      });
      return chatIntegrationView(created);
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw nameTaken();
    }
    throw error;
  }
}

export interface ChatIntegrationPatch {
  name?: string | undefined;
  url?: string | undefined;
  eventTypes?: string[] | undefined;
  isEnabled?: boolean | undefined;
}

export async function updateChatIntegration(deps: Deps, principal: Principal, id: string, patch: ChatIntegrationPatch) {
  const now = deps.now();
  try {
    return await deps.db.transaction(async (tx) => {
      const before = await ownedIntegration(tx, principal, id, "update");
      const isRedirect = patch.url !== undefined;
      const eventTypes =
        patch.eventTypes === undefined && !isRedirect
          ? undefined
          : assertEventTypes(principal, patch.eventTypes ?? before.eventTypes, isRedirect ? [] : before.eventTypes);
      const sealed =
        patch.url === undefined
          ? null
          : await assertChatUrl(tx, before.provider, patch.url).then(async ({ url, host }) => ({
              host,
              urlEnc: await deps.secrets.seal(tx, { vendorId: before.vendorId }, url, chatUrlAad(before)),
            }));
      const [updated] = await tx
        .update(chatIntegrations)
        .set({
          name: patch.name ?? before.name,
          isEnabled: patch.isEnabled ?? before.isEnabled,
          eventTypes: eventTypes ?? before.eventTypes,
          ...(sealed ? { urlEnc: sealed.urlEnc, urlHost: sealed.host, errorCode: null, errorAt: null } : {}),
          updatedAt: now,
        })
        .where(and(scoped(principal), eq(chatIntegrations.id, id)))
        .returning();
      if (!updated) {
        throw new AppError("not_found", NOT_FOUND);
      }
      await recordForPrincipal(tx, principal, {
        action: "chat_integration.updated",
        vendorId: principal.vendorId,
        mode: principal.mode,
        at: now,
        data: {
          integrationId: id,
          mode: principal.mode,
          changed: [
            ...(patch.name === undefined ? [] : ["name"]),
            ...(patch.url === undefined ? [] : ["url"]),
            ...(patch.eventTypes === undefined ? [] : ["eventTypes"]),
            ...(patch.isEnabled === undefined ? [] : ["isEnabled"]),
          ],
        },
      });
      return chatIntegrationView(updated);
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw nameTaken();
    }
    throw error;
  }
}

export async function deleteChatIntegration(deps: BaseDeps, principal: Principal, id: string) {
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    await ownedIntegration(tx, principal, id, "update");
    await tx.delete(chatIntegrations).where(and(scoped(principal), eq(chatIntegrations.id, id)));
    await recordForPrincipal(tx, principal, {
      action: "chat_integration.deleted",
      vendorId: principal.vendorId,
      mode: principal.mode,
      at: now,
      data: { integrationId: id, mode: principal.mode },
    });
  });
}

export async function testChatIntegration(
  deps: Deps,
  principal: Principal,
  id: string,
  content: ChatContent,
): Promise<{ ok: boolean; code: "retry" | "rejected" | "broken" | null }> {
  const row = await ownedIntegration(deps.db, principal, id);
  const outcome = await sendChat(deps, row, content);
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    if (outcome.kind === "sent") {
      await tx
        .update(chatIntegrations)
        .set({ errorCode: null, errorAt: null, lastSentAt: now })
        .where(and(scoped(principal), eq(chatIntegrations.id, id)));
    }
    if (outcome.kind === "broken" && outcome.code === "address_not_allowed") {
      await breakIntegration(tx, row, outcome, now);
    }
    await recordForPrincipal(tx, principal, {
      action: "chat_integration.tested",
      vendorId: principal.vendorId,
      mode: principal.mode,
      at: now,
      data: { integrationId: id, mode: principal.mode, ok: outcome.kind === "sent" },
    });
  });
  return { ok: outcome.kind === "sent", code: outcome.kind === "sent" ? null : outcome.kind };
}

export interface ChatTarget {
  vendorId: string;
  mode: string | null;
  eventId: string;
  eventType: string;
  integrationIds?: readonly string[];
  now: Date;
}

export async function enqueueChatMessages(tx: Tx, target: ChatTarget) {
  const mode = target.mode ?? "live";
  const subscribed = arrayContains(chatIntegrations.eventTypes, [target.eventType]);
  const named =
    target.integrationIds && target.integrationIds.length > 0
      ? inArray(chatIntegrations.id, [...target.integrationIds])
      : undefined;
  const found = await tx
    .select({ id: chatIntegrations.id })
    .from(chatIntegrations)
    .where(
      and(
        eq(chatIntegrations.vendorId, target.vendorId),
        eq(chatIntegrations.mode, mode),
        eq(chatIntegrations.isEnabled, true),
        isNull(chatIntegrations.errorCode),
        named ? or(subscribed, named) : subscribed,
      ),
    );
  if (found.length === 0) {
    return;
  }
  await tx
    .insert(chatMessages)
    .values(
      found.map((row) => ({
        id: newId("chm_", target.now),
        vendorId: target.vendorId,
        chatIntegrationId: row.id,
        notificationEventId: target.eventId,
        nextAttemptAt: target.now,
        createdAt: target.now,
      })),
    )
    .onConflictDoNothing({ target: [chatMessages.chatIntegrationId, chatMessages.notificationEventId] });
}
