import { modeSchema } from "@marquekey/contracts/primitives";
import { type WebhookEnvelope, webhookEnvelopeSchema } from "@marquekey/contracts/webhook";
import { apiKeys } from "@marquekey/db/api-keys";
import { breakGlass } from "@marquekey/db/break-glass";
import { devListenSecrets, devListenSessions, type ListenCredentialKind } from "@marquekey/db/dev-listen";
import { events } from "@marquekey/db/events";
import { memberships } from "@marquekey/db/members";
import { sessions } from "@marquekey/db/sessions";
import { users } from "@marquekey/db/users";
import { DELIVERY_STATUS, webhookDeliveries } from "@marquekey/db/webhooks";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { type Permission, type Role, roleAllows } from "@marquekey/platform/roles";
import { generateSecret } from "@marquekey/platform/secrets";
import { addSeconds, daysBefore, numericDate } from "@marquekey/platform/time";
import { and, asc, eq, inArray, isNotNull, isNull, lt, ne, or, type SQL, sql } from "drizzle-orm";
import { principalActor, recordEvent, recordForPrincipal } from "../audit/audit.service.ts";
import { eventActionOf, sameEvent } from "../events/events.service.ts";
import type { Actor, BaseDeps, Deps, Principal, Tx } from "../infra/context.ts";
import { AppError, notFound } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { resellerMatches } from "../infra/scope.ts";
import { readVendorSettings, vendorSetting } from "../infra/settings.ts";
import { envelopeOf, signatureHeader, WEBHOOK_API_VERSION } from "../webhooks/webhooks.deliver.ts";
import { assertProductsOfMode, resellerProduct, WEBHOOK_EVENTS } from "../webhooks/webhooks.service.ts";

export const LISTEN_END = "end";
export const listenChannel = (sessionId: string) => `dev_listen.${sessionId}`;

const DELIVERY_NOT_FOUND = defineMessage("delivery not found");
const SESSION_NOT_FOUND = defineMessage("listen session not found");
const LISTEN_DELIVERIES_ORDER: Keyset = {
  sort: webhookDeliveries.createdAt,
  id: webhookDeliveries.id,
  direction: "desc",
};

type SessionRow = typeof devListenSessions.$inferSelect;

const LISTEN_PERMISSION: Permission = "webhooks:manage";
const LISTEN_SCOPE = "webhooks:write";
type EndReason = "closed" | "idle" | "replaced" | "credential_gone";

interface Credential {
  kind: ListenCredentialKind;
  id: string;
}

export function credentialOf(principal: Principal): Credential {
  if (principal.apiKey) {
    return { kind: "api_key", id: principal.apiKey.id };
  }
  if (principal.session) {
    return { kind: principal.session.kind === "cli" ? "cli" : "cookie", id: principal.session.id };
  }
  throw new AppError("forbidden", defineMessage("listen needs a CLI session or an API key"));
}

function assertTestMode(principal: Principal) {
  if (principal.mode === "live") {
    throw new AppError("listen_test_only", defineMessage("listen only works in test mode"));
  }
}

export function secretAad(vendorId: string, mode: string, credential: Credential): string {
  return `dev_listen_secrets:${vendorId}:${mode}:${credential.kind}:${credential.id}`;
}

function ownSecret(principal: Principal, credential: Credential): SQL | undefined {
  return and(
    eq(devListenSecrets.vendorId, principal.vendorId),
    eq(devListenSecrets.mode, principal.mode),
    eq(devListenSecrets.credentialKind, credential.kind),
    eq(devListenSecrets.credentialId, credential.id),
  );
}

function ownSessions(principal: Principal, credential: Credential): SQL | undefined {
  return and(
    eq(devListenSessions.vendorId, principal.vendorId),
    eq(devListenSessions.mode, principal.mode),
    resellerMatches(devListenSessions.resellerId, principal),
    credential.kind === "api_key"
      ? eq(devListenSessions.apiKeyId, credential.id)
      : eq(devListenSessions.sessionId, credential.id),
  );
}

function visibleSessions(principal: Principal): SQL | undefined {
  const ids = principal.productIds;
  return and(
    eq(devListenSessions.vendorId, principal.vendorId),
    eq(devListenSessions.mode, principal.mode),
    resellerMatches(devListenSessions.resellerId, principal),
    ids
      ? sql`${devListenSessions.productIds} <@ ${sql`array[${sql.join(
          ids.map((id) => sql`${id}`),
          sql`, `,
        )}]::text[]`}`
      : undefined,
  );
}

async function lockCredential(tx: Tx, principal: Principal, credential: Credential) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`dev_listen:${principal.vendorId}:${principal.mode}:${credential.kind}:${credential.id}`}))`,
  );
}

async function sealSecret(deps: Deps, tx: Tx, principal: Principal, credential: Credential, secret: string) {
  return deps.secrets.seal(
    tx,
    { vendorId: principal.vendorId },
    secret,
    secretAad(principal.vendorId, principal.mode, credential),
  );
}

async function listenSecret(deps: Deps, tx: Tx, principal: Principal, credential: Credential): Promise<string> {
  const [found] = await tx.select().from(devListenSecrets).where(ownSecret(principal, credential));
  if (found) {
    return deps.secrets.open(
      tx,
      { vendorId: principal.vendorId },
      found.secretEnc,
      secretAad(principal.vendorId, principal.mode, credential),
    );
  }
  const secret = generateSecret("mk_whsec_");
  await tx.insert(devListenSecrets).values({
    vendorId: principal.vendorId,
    mode: principal.mode,
    credentialKind: credential.kind,
    credentialId: credential.id,
    secretEnc: await sealSecret(deps, tx, principal, credential, secret),
    createdAt: deps.now(),
  });
  return secret;
}

export async function rotateListenSecret(deps: Deps, principal: Principal) {
  assertTestMode(principal);
  const credential = credentialOf(principal);
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    await lockCredential(tx, principal, credential);
    const secretEnc = await sealSecret(deps, tx, principal, credential, generateSecret("mk_whsec_"));
    await tx
      .insert(devListenSecrets)
      .values({
        vendorId: principal.vendorId,
        mode: principal.mode,
        credentialKind: credential.kind,
        credentialId: credential.id,
        secretEnc,
        rotatedAt: now,
        createdAt: now,
      })
      .onConflictDoUpdate({
        target: [
          devListenSecrets.vendorId,
          devListenSecrets.mode,
          devListenSecrets.credentialKind,
          devListenSecrets.credentialId,
        ],
        set: { secretEnc, rotatedAt: now },
      });
    await recordForPrincipal(tx, principal, {
      action: "dev_listen.secret_rotated",
      vendorId: principal.vendorId,
      mode: principal.mode,
      at: now,
      data: { credentialKind: credential.kind },
    });
  });
}

export function expandEvents(patterns: readonly string[]): string[] {
  const names = new Set<string>();
  for (const pattern of patterns.length > 0 ? patterns : ["*"]) {
    const matched = WEBHOOK_EVENTS.filter(
      (name) =>
        pattern === "*" || name === pattern || (pattern.endsWith(".*") && name.startsWith(pattern.slice(0, -1))),
    );
    if (matched.length === 0) {
      throw new AppError("invalid_request", defineMessage("no webhook event matches {pattern}"), { pattern });
    }
    for (const name of matched) {
      names.add(name);
    }
  }
  return [...names].sort();
}

async function listenProducts(tx: Tx, principal: Principal, productId: string | undefined) {
  const resellerProductId = await resellerProduct(tx, principal);
  if (resellerProductId) {
    if (productId !== undefined && productId !== resellerProductId) {
      throw notFound("product");
    }
    return { productIds: [resellerProductId], resellerProductId };
  }
  const restricted = principal.productIds;
  const productIds = productId !== undefined ? [productId] : [...(restricted ?? [])];
  if (productIds.length > 0) {
    await assertProductsOfMode(tx, principal, productIds);
  }
  if (restricted && !productIds.every((product) => restricted.includes(product))) {
    throw notFound("product");
  }
  return { productIds: productIds.length > 0 ? productIds : null, resellerProductId: null };
}

async function endSessions(tx: Tx, rows: readonly SessionRow[], reason: EndReason, at: Date, actor: Actor) {
  if (rows.length === 0) {
    return;
  }
  const [first] = rows;
  const vendorId = first?.vendorId ?? "";
  const ids = rows.map((row) => row.id);
  await tx
    .update(devListenSessions)
    .set({ endedAt: at })
    .where(and(eq(devListenSessions.vendorId, vendorId), inArray(devListenSessions.id, ids)));
  await tx
    .update(webhookDeliveries)
    .set({ status: DELIVERY_STATUS.dead, lastError: "listen_ended", nextAttemptAt: null, lockedUntil: null })
    .where(
      and(
        eq(webhookDeliveries.vendorId, vendorId),
        inArray(webhookDeliveries.listenSessionId, ids),
        eq(webhookDeliveries.status, DELIVERY_STATUS.pending),
      ),
    );
  for (const row of rows) {
    await recordEvent(tx, actor, {
      action: "dev_listen.ended",
      vendorId: row.vendorId,
      mode: row.mode,
      resellerId: row.resellerId,
      at,
      data: { sessionId: row.id, reason },
    });
    await tx.execute(sql`select pg_notify(${listenChannel(row.id)}, ${LISTEN_END})`);
  }
}

export interface ListenInput {
  events: readonly string[];
  productId?: string | undefined;
  lastEventId?: string | undefined;
}

export interface OpenedListen {
  session: SessionRow;
  secret: string;
  isResumed: boolean;
}

const sessionIdOf = (lastEventId: string | undefined) => lastEventId?.split(":")[0] || undefined;

export async function openListenSession(deps: Deps, principal: Principal, input: ListenInput): Promise<OpenedListen> {
  assertTestMode(principal);
  const credential = credentialOf(principal);
  const now = deps.now();
  const settings = await readVendorSettings(deps.db, principal.vendorId, [
    "devListen.idleTimeoutSeconds",
    "devListen.maxSessionsPerCredential",
  ]);
  const idleSince = addSeconds(now, -settings["devListen.idleTimeoutSeconds"]);
  const actor = { type: "system" } as const;
  const opened = await deps.db.transaction(async (tx): Promise<OpenedListen | null> => {
    await lockCredential(tx, principal, credential);
    const secret = await listenSecret(deps, tx, principal, credential);
    const resumedId = sessionIdOf(input.lastEventId);
    if (resumedId) {
      const [known] = await tx
        .select()
        .from(devListenSessions)
        .where(and(ownSessions(principal, credential), eq(devListenSessions.id, resumedId)));
      if (known && (known.endedAt !== null || known.lastSeenAt < idleSince)) {
        await endSessions(tx, known.endedAt === null ? [known] : [], "idle", now, actor);
        return null;
      }
      if (known) {
        const [touched] = await tx
          .update(devListenSessions)
          .set({ lastSeenAt: now })
          .where(and(eq(devListenSessions.vendorId, known.vendorId), eq(devListenSessions.id, known.id)))
          .returning();
        return { session: touched ?? known, secret, isResumed: true };
      }
    }
    const products = await listenProducts(tx, principal, input.productId);
    const eventNames = expandEvents(input.events);
    const open = await tx
      .select()
      .from(devListenSessions)
      .where(and(ownSessions(principal, credential), isNull(devListenSessions.endedAt)))
      .orderBy(asc(devListenSessions.createdAt), asc(devListenSessions.id));
    const excess = open.length - settings["devListen.maxSessionsPerCredential"] + 1;
    await endSessions(tx, open.slice(0, Math.max(0, excess)), "replaced", now, actor);
    const [created] = await tx
      .insert(devListenSessions)
      .values({
        id: newId("lst_", now),
        vendorId: principal.vendorId,
        mode: principal.mode,
        resellerId: principal.resellerId,
        resellerProductId: products.resellerProductId,
        sessionId: credential.kind === "api_key" ? null : credential.id,
        apiKeyId: credential.kind === "api_key" ? credential.id : null,
        events: eventNames,
        productIds: products.productIds,
        connectedAt: now,
        lastSeenAt: now,
        createdAt: now,
      })
      .returning();
    if (!created) {
      throw new Error("the listen session was not created");
    }
    await recordForPrincipal(tx, principal, {
      action: "dev_listen.started",
      vendorId: principal.vendorId,
      mode: principal.mode,
      at: now,
      data: { sessionId: created.id, events: created.events, productIds: created.productIds },
    });
    return { session: created, secret, isResumed: false };
  });
  if (!opened) {
    throw new AppError("listen_session_ended", defineMessage("the listen session ended"));
  }
  return opened;
}

export async function endListenSession(deps: BaseDeps, principal: Principal, id: string) {
  assertTestMode(principal);
  await deps.db.transaction(async (tx) => {
    const [found] = await tx
      .select()
      .from(devListenSessions)
      .where(and(visibleSessions(principal), eq(devListenSessions.id, id)))
      .for("update");
    if (!found) {
      throw new AppError("not_found", SESSION_NOT_FOUND);
    }
    if (found.endedAt === null) {
      await endSessions(tx, [found], "closed", deps.now(), principalActor(principal));
    }
  });
}

export async function touchListenSession(deps: Pick<BaseDeps, "db" | "now">, session: SessionRow) {
  await deps.db
    .update(devListenSessions)
    .set({ lastSeenAt: deps.now() })
    .where(
      and(
        eq(devListenSessions.vendorId, session.vendorId),
        eq(devListenSessions.id, session.id),
        isNull(devListenSessions.endedAt),
      ),
    );
}

export async function pendingListenDeliveries(db: BaseDeps["db"], session: SessionRow): Promise<string[]> {
  const rows = await db
    .select({ id: webhookDeliveries.id })
    .from(webhookDeliveries)
    .where(
      and(
        eq(webhookDeliveries.vendorId, session.vendorId),
        eq(webhookDeliveries.mode, session.mode),
        eq(webhookDeliveries.listenSessionId, session.id),
        eq(webhookDeliveries.status, DELIVERY_STATUS.pending),
      ),
    )
    .orderBy(asc(webhookDeliveries.createdAt), asc(webhookDeliveries.id));
  return rows.map((row) => row.id);
}

export interface ListenMessage {
  deliveryId: string;
  type: string;
  synthetic: boolean;
  body: string;
  signature: string;
}

function signedMessage(
  deps: Pick<BaseDeps, "now">,
  secret: string,
  deliveryId: string,
  envelope: WebhookEnvelope,
  synthetic: boolean,
): ListenMessage {
  const body = JSON.stringify(envelope);
  return {
    deliveryId,
    type: envelope.type,
    synthetic,
    body,
    signature: signatureHeader([secret], numericDate(deps.now()), body),
  };
}

export async function listenDelivery(
  deps: Pick<BaseDeps, "db" | "now">,
  session: SessionRow,
  secret: string,
  deliveryId: string,
): Promise<ListenMessage | null> {
  const [found] = await deps.db
    .select({ delivery: webhookDeliveries, event: events })
    .from(webhookDeliveries)
    .innerJoin(events, sameEvent(webhookDeliveries))
    .where(
      and(
        eq(webhookDeliveries.vendorId, session.vendorId),
        eq(webhookDeliveries.mode, session.mode),
        eq(webhookDeliveries.listenSessionId, session.id),
        eq(webhookDeliveries.id, deliveryId),
        eq(webhookDeliveries.status, DELIVERY_STATUS.pending),
      ),
    );
  if (!found) {
    return null;
  }
  return signedMessage(deps, secret, found.delivery.id, envelopeOf(found.event, session), false);
}

export function syntheticMessage(deps: Pick<BaseDeps, "now">, secret: string, payload: string): ListenMessage | null {
  try {
    const parsed = JSON.parse(payload) as { deliveryId?: unknown; envelope?: unknown };
    const envelope = webhookEnvelopeSchema.safeParse(parsed.envelope);
    if (typeof parsed.deliveryId !== "string" || !envelope.success) {
      return null;
    }
    return signedMessage(deps, secret, parsed.deliveryId, envelope.data, true);
  } catch {
    return null;
  }
}

export interface TriggerInput {
  event: string;
  productId?: string | undefined;
}

export async function triggerListenEvent(deps: Deps, principal: Principal, input: TriggerInput) {
  assertTestMode(principal);
  const credential = credentialOf(principal);
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const products = await listenProducts(tx, principal, input.productId);
    const productId = input.productId ?? products.resellerProductId ?? undefined;
    const sessions = await tx
      .select({ id: devListenSessions.id })
      .from(devListenSessions)
      .where(
        and(
          ownSessions(principal, credential),
          isNull(devListenSessions.endedAt),
          sql`${input.event} = any(${devListenSessions.events})`,
          productId === undefined
            ? isNull(devListenSessions.productIds)
            : sql`(${devListenSessions.productIds} is null or ${productId} = any(${devListenSessions.productIds}))`,
        ),
      );
    for (const session of sessions) {
      const envelope = webhookEnvelopeSchema.parse({
        id: newId("evt_", now),
        type: input.event,
        createdAt: now.toISOString(),
        mode: modeSchema.parse(principal.mode),
        ...(productId === undefined ? {} : { productId }),
        data: {},
        apiVersion: WEBHOOK_API_VERSION,
      });
      const payload = JSON.stringify({ deliveryId: newId("whd_", now), envelope });
      await tx.execute(sql`select pg_notify(${listenChannel(session.id)}, ${payload})`);
    }
    return { sessions: sessions.length };
  });
}

type DeliveryRow = typeof webhookDeliveries.$inferSelect;

function listenDeliveryView(row: DeliveryRow, eventAction: string | null) {
  return {
    id: row.id,
    target: "cli" as const,
    sessionId: row.listenSessionId ?? "",
    eventId: row.eventId,
    eventAction,
    status: row.status,
    attempts: row.attempts,
    lastResponseCode: row.lastResponseCode,
    lastError: row.lastError,
    deliveredAt: row.deliveredAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function visibleDeliveries() {
  return and(
    eq(devListenSessions.vendorId, webhookDeliveries.vendorId),
    eq(devListenSessions.mode, webhookDeliveries.mode),
    eq(devListenSessions.id, webhookDeliveries.listenSessionId),
  );
}

export async function listListenDeliveries(deps: BaseDeps, principal: Principal, request: PageRequest) {
  const window = await pageWindow(deps.db, request, "whd_");
  const rows = await deps.db
    .select({ delivery: webhookDeliveries, action: events.action })
    .from(webhookDeliveries)
    .innerJoin(devListenSessions, visibleDeliveries())
    .leftJoin(events, sameEvent(webhookDeliveries))
    .where(
      and(
        visibleSessions(principal),
        isNotNull(webhookDeliveries.listenSessionId),
        afterPosition(window, LISTEN_DELIVERIES_ORDER),
      ),
    )
    .orderBy(...orderOf(LISTEN_DELIVERIES_ORDER))
    .limit(window.limit + 1);
  return toPage(
    rows,
    window,
    (row) => ({ key: row.delivery.createdAt, id: row.delivery.id }),
    (row) => listenDeliveryView(row.delivery, row.action),
  );
}

export interface ListenResult {
  status: number | null;
  error?: "unreachable" | "timeout" | undefined;
}

function listenFailure(result: ListenResult, isOk: boolean): string | null {
  if (isOk) {
    return null;
  }
  return result.status === null ? (result.error ?? "unreachable") : "http_status";
}

export async function recordListenResult(
  deps: BaseDeps,
  principal: Principal,
  deliveryId: string,
  result: ListenResult,
) {
  assertTestMode(principal);
  const now = deps.now();
  const isOk = result.status !== null && result.status >= 200 && result.status < 300;
  return deps.db.transaction(async (tx) => {
    const [found] = await tx
      .select({ delivery: webhookDeliveries })
      .from(webhookDeliveries)
      .innerJoin(devListenSessions, visibleDeliveries())
      .where(and(visibleSessions(principal), eq(webhookDeliveries.id, deliveryId)))
      .for("update", { of: webhookDeliveries });
    if (!found) {
      throw new AppError("not_found", DELIVERY_NOT_FOUND);
    }
    const { delivery } = found;
    if (delivery.status !== DELIVERY_STATUS.pending) {
      return listenDeliveryView(delivery, await eventActionOf(tx, delivery));
    }
    const [settled] = await tx
      .update(webhookDeliveries)
      .set({
        status: isOk ? DELIVERY_STATUS.delivered : DELIVERY_STATUS.dead,
        attempts: delivery.attempts + 1,
        lastResponseCode: result.status,
        lastError: listenFailure(result, isOk),
        deliveredAt: isOk ? now : null,
        nextAttemptAt: null,
        lockedUntil: null,
      })
      .where(
        and(
          eq(webhookDeliveries.vendorId, delivery.vendorId),
          eq(webhookDeliveries.mode, delivery.mode),
          eq(webhookDeliveries.id, delivery.id),
        ),
      )
      .returning();
    if (!settled) {
      throw new AppError("not_found", DELIVERY_NOT_FOUND);
    }
    return listenDeliveryView(settled, await eventActionOf(tx, settled));
  });
}

function groupByVendor(rows: readonly SessionRow[]): Map<string, SessionRow[]> {
  const groups = new Map<string, SessionRow[]>();
  for (const row of rows) {
    groups.set(row.vendorId, [...(groups.get(row.vendorId) ?? []), row]);
  }
  return groups;
}

interface HolderAccess {
  session: SessionRow;
  role: Role | null;
  scopes: string[] | null;
  deactivated: boolean;
  breakGlass: boolean;
}

function stillAllowed(row: HolderAccess): boolean {
  const mode = modeSchema.parse(row.session.mode);
  if (row.deactivated) {
    return false;
  }
  if (row.session.apiKeyId !== null) {
    return (
      row.role !== null &&
      roleAllows(row.role, LISTEN_PERMISSION, "read", mode) &&
      (row.scopes ?? []).includes(LISTEN_SCOPE)
    );
  }
  return row.role === null ? row.breakGlass : roleAllows(row.role, LISTEN_PERMISSION, "read", mode);
}

async function credentialGone(db: BaseDeps["db"], now: Date) {
  const holder = sql`coalesce(${apiKeys.createdBy}, ${sessions.userId})`;
  const rows = await db
    .select({
      session: devListenSessions,
      lost: sql<boolean>`coalesce(${or(
        isNotNull(apiKeys.revokedAt),
        lt(apiKeys.expiresAt, now),
        and(isNotNull(devListenSessions.apiKeyId), isNull(apiKeys.createdBy)),
        and(isNotNull(devListenSessions.sessionId), isNull(sessions.id)),
        lt(sessions.expiresAt, now),
        ne(sessions.vendorId, devListenSessions.vendorId),
      )}, false)`,
      role: memberships.role,
      scopes: apiKeys.scopes,
      deactivated: sql<boolean>`${users.deactivatedAt} is not null`,
      breakGlass: sql<boolean>`exists (select 1 from ${breakGlass} where ${breakGlass.userId} = ${sessions.userId}
        and ${breakGlass.revokedAt} is null and ${breakGlass.expiresAt} > ${now.toISOString()}::timestamptz)`,
    })
    .from(devListenSessions)
    .leftJoin(
      apiKeys,
      and(
        eq(apiKeys.vendorId, devListenSessions.vendorId),
        eq(apiKeys.mode, devListenSessions.mode),
        eq(apiKeys.id, devListenSessions.apiKeyId),
      ),
    )
    .leftJoin(sessions, eq(sessions.id, devListenSessions.sessionId))
    .leftJoin(memberships, and(eq(memberships.vendorId, devListenSessions.vendorId), eq(memberships.userId, holder)))
    .leftJoin(users, eq(users.id, holder))
    .where(isNull(devListenSessions.endedAt));
  return rows.filter((row) => row.lost || !stillAllowed(row)).map((row) => row.session);
}

async function deleteOrphanSecrets(db: BaseDeps["db"], now: Date) {
  await db.execute(sql`
    delete from ${devListenSecrets} s
     where (s.credential_kind = 'api_key' and not exists (
             select 1 from ${apiKeys} k
              where k.vendor_id = s.vendor_id and k.mode = s.mode and k.id = s.credential_id
                and k.revoked_at is null and (k.expires_at is null or k.expires_at > ${now.toISOString()}::timestamptz)))
        or (s.credential_kind <> 'api_key' and not exists (
             select 1 from ${sessions} w
              where w.id = s.credential_id and w.vendor_id = s.vendor_id
                and w.expires_at > ${now.toISOString()}::timestamptz))`);
}

async function purgeEndedSessions(db: BaseDeps["db"], now: Date) {
  const vendors = await db.selectDistinct({ id: devListenSessions.vendorId }).from(devListenSessions);
  for (const { id } of vendors) {
    const days = await vendorSetting(db, id, "webhooks.deliveryRetentionDays");
    await db
      .delete(devListenSessions)
      .where(and(eq(devListenSessions.vendorId, id), lt(devListenSessions.endedAt, daysBefore(now, days))));
  }
}

export async function expireListenSessions(deps: Pick<BaseDeps, "db" | "now">): Promise<number> {
  const now = deps.now();
  const system = { type: "system" } as const;
  const goneIds = new Set((await credentialGone(deps.db, now)).map((row) => row.id));
  const open = await deps.db.select().from(devListenSessions).where(isNull(devListenSessions.endedAt));
  let ended = 0;
  for (const [vendorId, rows] of groupByVendor(open)) {
    const idleSince = addSeconds(now, -(await vendorSetting(deps.db, vendorId, "devListen.idleTimeoutSeconds")));
    const lost = rows.filter((row) => goneIds.has(row.id));
    const idle = rows.filter((row) => row.lastSeenAt < idleSince && !goneIds.has(row.id));
    await deps.db.transaction(async (tx) => {
      await endSessions(tx, idle, "idle", now, system);
      await endSessions(tx, lost, "credential_gone", now, system);
    });
    ended += idle.length + lost.length;
  }
  await purgeEndedSessions(deps.db, now);
  await deleteOrphanSecrets(deps.db, now);
  return ended;
}
