import { randomUUID } from "node:crypto";
import { productModes } from "@marquekey/db/products";
import { type StripeConnectionStatus, stripeConnections } from "@marquekey/db/stripe";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import { principalActor, recordEvent, recordForPrincipal } from "../audit/audit.service.ts";
import type { Actor, BaseDeps, Deps, Principal, Tx } from "../infra/context.ts";
import { AppError, failureOf, isUniqueViolation, notFound } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { ownedProduct } from "../infra/products.ts";
import { resellerMatches } from "../infra/scope.ts";
import {
  type FormParams,
  STRIPE_API_VERSION,
  StripeApiError,
  type StripeAuth,
  type StripeClient,
} from "../infra/stripe.ts";
import { readInstanceSecret } from "../instance-secrets/instance-secrets.service.ts";
import { emitNotice, modeOf } from "../notifications/notifications.service.ts";
import {
  assignStripeConnectionToUnassigned,
  productsUsingStripeConnection,
  releaseStripeConnection,
  setStripeConnection,
} from "../products/products.stripe.ts";
import { assertOwnerProof } from "../sessions/sessions.service.ts";
import { turnOffStripeSwitches } from "../store-settings/store-settings.service.ts";
import {
  cancelSubscriptionsOfConnection,
  type LiveSubscription,
  liveSubscriptionsOf,
  markCancelAtPeriodEnd,
  requestSyncOfConnection,
} from "../subscriptions/subscriptions.service.ts";
import { closeOpenCheckouts, expireOrder } from "./stripe-connections.checkouts.ts";

export type ConnectionRow = typeof stripeConnections.$inferSelect;
export type ConnectionScope = Pick<Principal, "vendorId" | "mode" | "resellerId">;

export const STRIPE_WEBHOOK_EVENTS = [
  "checkout.session.completed",
  "checkout.session.expired",
  "invoice.created",
  "invoice.paid",
  "invoice.payment_failed",
  "invoice.payment_action_required",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "charge.refunded",
  "charge.dispute.created",
  "charge.dispute.closed",
];

export const STRIPE_CONNECT_WEBHOOK_EVENTS = [...STRIPE_WEBHOOK_EVENTS, "account.application.deauthorized"];

interface StripePermission {
  resource: string;
  access: "read" | "write";
  method: "GET" | "POST";
  path: string;
  dashboardName: string;
}

const write = (resource: string, path: string, dashboardName: string): StripePermission => ({
  resource,
  access: "write",
  method: "POST",
  path,
  dashboardName,
});

const read = (resource: string, path: string, dashboardName: string): StripePermission => ({
  resource,
  access: "read",
  method: "GET",
  path,
  dashboardName,
});

const STRIPE_PERMISSIONS: readonly StripePermission[] = [
  write("checkout_sessions", "/v1/checkout/sessions", "rak_checkout_session_write"),
  write("customers", "/v1/customers", "rak_customer_write"),
  write("products", "/v1/products", "rak_product_write"),
  write("prices", "/v1/prices", "rak_price_write"),
  write("subscriptions", "/v1/subscriptions", "rak_subscription_write"),
  write("invoices", "/v1/invoices", "rak_invoice_write"),
  write("invoice_items", "/v1/invoiceitems", "rak_invoice_item_write"),
  write("refunds", "/v1/refunds", "rak_refund_write"),
  write("billing_portal", "/v1/billing_portal/configurations", "rak_billing_portal_write"),
  write("webhook_endpoints", "/v1/webhook_endpoints", "rak_webhook_write"),
  read("charges", "/v1/charges", "rak_charge_read"),
  read("payment_intents", "/v1/payment_intents", "rak_payment_intent_read"),
  read("disputes", "/v1/disputes", "rak_dispute_read"),
  read("invoice_payments", "/v1/invoice_payments", "rak_invoice_payment_read"),
];

const KEY_PATTERN = /^(rk|sk)_(test|live)_[A-Za-z0-9]{8,255}$/;
const CONNECTIONS_ORDER: Keyset = { sort: stripeConnections.connectedAt, id: stripeConnections.id, direction: "desc" };
const CONNECTION_NOT_FOUND = defineMessage("Stripe connection not found");

export function connectionSecretAad(row: Pick<ConnectionRow, "vendorId" | "mode" | "id">, part: "key" | "webhook") {
  return `stripe_connections:${row.vendorId}:${row.mode}:${row.id}:${part}`;
}

function connectionView(row: ConnectionRow, productIds: readonly string[]) {
  return {
    id: row.id,
    mode: row.mode,
    kind: row.kind,
    accountId: row.accountId,
    livemode: row.livemode,
    status: row.status,
    lastError: row.lastError,
    hasWebhookEndpoint: row.webhookEndpointId !== null,
    productIds: [...productIds],
    connectedAt: row.connectedAt.toISOString(),
    disconnectedAt: row.disconnectedAt?.toISOString() ?? null,
  };
}

export function isLiveMode(mode: string): boolean {
  return mode === "live";
}

const ConnectPlatform = z.object({
  clientId: z.string(),
  secretKey: z.string(),
  webhookEndpointId: z.string(),
  webhookSecret: z.string(),
});

export type ConnectPlatformValue = z.infer<typeof ConnectPlatform>;

export function connectPlatformName(mode: string): string {
  return `stripe_connect_${isLiveMode(mode) ? "live" : "test"}`;
}

export async function connectPlatformOf(
  deps: Pick<Deps, "secrets">,
  db: BaseDeps["db"],
  mode: string,
): Promise<ConnectPlatformValue | null> {
  const stored = await readInstanceSecret(db, deps, connectPlatformName(mode));
  return stored === null ? null : ConnectPlatform.parse(JSON.parse(stored));
}

function scopeWhere(scope: ConnectionScope) {
  return and(
    eq(stripeConnections.vendorId, scope.vendorId),
    eq(stripeConnections.mode, scope.mode),
    resellerMatches(stripeConnections.resellerId, scope),
  );
}

export async function findConnection(
  db: BaseDeps["db"],
  scope: ConnectionScope,
  id: string,
  lock?: "update",
): Promise<ConnectionRow> {
  const query = db
    .select()
    .from(stripeConnections)
    .where(and(scopeWhere(scope), eq(stripeConnections.id, id), ne(stripeConnections.status, "disconnected")));
  const [row] = lock ? await query.for(lock) : await query;
  if (!row) {
    throw new AppError("not_found", CONNECTION_NOT_FOUND);
  }
  return row;
}

async function productIdsOf(db: BaseDeps["db"], rows: readonly ConnectionRow[]): Promise<Map<string, string[]>> {
  const byConnection = new Map<string, string[]>();
  const [first] = rows;
  if (!first) {
    return byConnection;
  }
  const assigned = await db
    .select({ productId: productModes.productId, connectionId: productModes.stripeConnectionId })
    .from(productModes)
    .where(
      and(
        eq(productModes.vendorId, first.vendorId),
        eq(productModes.mode, first.mode),
        inArray(
          productModes.stripeConnectionId,
          rows.map((row) => row.id),
        ),
      ),
    );
  for (const { productId, connectionId } of assigned) {
    if (connectionId) {
      byConnection.set(connectionId, [...(byConnection.get(connectionId) ?? []), productId].sort());
    }
  }
  return byConnection;
}

export async function listConnections(deps: Pick<Deps, "db">, principal: Principal, request: PageRequest) {
  const window = await pageWindow(deps.db, request, "stc_");
  const rows = await deps.db
    .select()
    .from(stripeConnections)
    .where(and(scopeWhere(principal), afterPosition(window, CONNECTIONS_ORDER)))
    .orderBy(...orderOf(CONNECTIONS_ORDER))
    .limit(window.limit + 1);
  const assigned = await productIdsOf(deps.db, rows);
  return toPage(
    rows,
    window,
    (row) => ({ key: row.connectedAt, id: row.id }),
    (row) => connectionView(row, assigned.get(row.id) ?? []),
  );
}

export function stripeFailure(error: unknown): unknown {
  if (!(error instanceof StripeApiError)) {
    return error;
  }
  if (error.status === 401) {
    return new AppError("stripe_key_invalid", defineMessage("Stripe rejected the key"));
  }
  return new AppError("stripe_unavailable", defineMessage("Stripe answered {status}"), { status: error.status });
}

function parseKey(secretKey: string, mode: string) {
  const match = KEY_PATTERN.exec(secretKey);
  if (!match) {
    throw new AppError(
      "stripe_key_invalid",
      defineMessage("secretKey: a Stripe key starts with rk_test_, rk_live_, sk_test_ or sk_live_"),
      {},
      { setting: "secretKey" },
    );
  }
  const isLive = match[2] === "live";
  if (isLive !== isLiveMode(mode)) {
    throw new AppError(
      "mode_mismatch",
      defineMessage("secretKey: this is a {keyMode} key and this is {mode} mode"),
      {
        keyMode: isLive ? "live" : "test",
        mode,
      },
      { setting: "secretKey" },
    );
  }
  return { isSecretKey: match[1] === "sk" };
}

function permissionFormUrl(missing: readonly StripePermission[], mode: string): string {
  const url = new URL(`https://dashboard.stripe.com/${isLiveMode(mode) ? "" : "test/"}apikeys/create`);
  url.searchParams.set("name", "Store");
  for (const permission of missing) {
    url.searchParams.append("permissions[]", permission.dashboardName);
  }
  return url.toString();
}

async function missingPermissions(
  client: StripeClient,
  needed: readonly StripePermission[] = STRIPE_PERMISSIONS,
): Promise<StripePermission[]> {
  const statuses = await Promise.all(
    needed.map((permission) =>
      client.probe(
        permission.method,
        permission.path,
        permission.access === "read" ? { limit: 1 } : { marquekey_probe: "1" },
      ),
    ),
  ).catch((error: unknown) => {
    throw stripeFailure(error);
  });
  if (statuses.includes(401)) {
    throw stripeFailure(new StripeApiError(401, "unauthorized"));
  }
  const failed = statuses.find((status) => status === 0 || status === 429 || status >= 500);
  if (failed !== undefined) {
    throw stripeFailure(new StripeApiError(failed, "unavailable"));
  }
  return needed.filter((_, index) => statuses[index] === 403);
}

export async function missingStripePermissions(client: StripeClient, resources: readonly string[], mode: string) {
  const needed = STRIPE_PERMISSIONS.filter((permission) => resources.includes(permission.resource));
  const missing = await missingPermissions(client, needed);
  return {
    missing: missing.map(({ resource, access }) => ({ resource, access })),
    formUrl: permissionFormUrl(missing, mode),
  };
}

function permissionsMissing(missing: readonly StripePermission[], mode: string) {
  return new AppError(
    "stripe_permissions_missing",
    defineMessage("the key cannot use: {resources}"),
    { resources: missing.map((permission) => `${permission.resource} (${permission.access})`).join(", ") },
    {
      missing: missing.map(({ resource, access }) => ({ resource, access })),
      formUrl: permissionFormUrl(missing, mode),
    },
  );
}

async function inspectKey(deps: Deps, secretKey: string, mode: string): Promise<string> {
  const client = deps.stripe.client({ secretKey });
  const account = await client.retrieveAccount().catch((error: unknown) => {
    throw stripeFailure(error);
  });
  const missing = await missingPermissions(client);
  if (missing.length > 0) {
    throw permissionsMissing(missing, mode);
  }
  return account.id;
}

export function accountInUse() {
  return new AppError(
    "stripe_account_in_use",
    defineMessage("this Stripe account in test mode already serves another test mode"),
  );
}

export async function assertAccountFree(
  db: BaseDeps["db"],
  scope: ConnectionScope,
  accountId: string,
  except?: string,
) {
  if (isLiveMode(scope.mode) || scope.resellerId !== null) {
    return;
  }
  const taken = await db
    .select({ id: stripeConnections.id })
    .from(stripeConnections)
    .where(
      and(
        eq(stripeConnections.vendorId, scope.vendorId),
        eq(stripeConnections.accountId, accountId),
        eq(stripeConnections.livemode, false),
        eq(stripeConnections.status, "active"),
        isNull(stripeConnections.resellerId),
      ),
    );
  if (taken.some((row) => row.id !== except)) {
    throw accountInUse();
  }
}

export interface StripeSide {
  webhookEndpointId: string | null;
  webhookSecret: string | null;
  billingPortalConfigurationId: string;
}

const PORTAL_CONFIGURATION: FormParams = {
  features: {
    customer_update: { enabled: false },
    invoice_history: { enabled: true },
    payment_method_update: { enabled: true },
    subscription_cancel: { enabled: true, mode: "at_period_end" },
    subscription_update: { enabled: false },
  },
};

export function publicUrlOf(deps: Pick<BaseDeps, "config">, path: string): string {
  return `${deps.config.MARQUEKEY_PUBLIC_URL.replace(/\/+$/, "")}${path}`;
}

export async function discardEndpoint(deps: Pick<Deps, "log">, client: StripeClient, endpointId: string | null) {
  if (!endpointId) {
    return;
  }
  await client.deleteWebhookEndpoint(endpointId).catch((error: unknown) => {
    deps.log("stripe.endpoint.discardFailed", {
      endpointId,
      status: error instanceof StripeApiError ? error.status : null,
    });
  });
}

export async function prepareStripeSide(
  deps: Deps,
  client: StripeClient,
  connection: Pick<ConnectionRow, "id" | "kind">,
): Promise<StripeSide> {
  const attempt = randomUUID();
  const endpoint =
    connection.kind === "api_key"
      ? await client
          .createWebhookEndpoint(
            {
              url: publicUrlOf(deps, `/v1/stripe/webhook/${connection.id}`),
              enabled_events: STRIPE_WEBHOOK_EVENTS,
              api_version: STRIPE_API_VERSION,
              metadata: { connection: connection.id },
            },
            `${connection.id}:webhook:${attempt}`,
          )
          .catch((error: unknown) => {
            throw stripeFailure(error);
          })
      : null;
  try {
    const portal = await client.createBillingPortalConfiguration(
      { ...PORTAL_CONFIGURATION, metadata: { connection: connection.id } },
      `${connection.id}:portal:${attempt}`,
    );
    return {
      webhookEndpointId: endpoint?.id ?? null,
      webhookSecret: endpoint?.secret ?? null,
      billingPortalConfigurationId: portal.id,
    };
  } catch (error) {
    await discardEndpoint(deps, client, endpoint?.id ?? null);
    throw stripeFailure(error);
  }
}

async function sealConnectionSecret(
  deps: Deps,
  tx: Tx,
  row: Pick<ConnectionRow, "vendorId" | "mode" | "id">,
  part: "key" | "webhook",
  value: string | null,
): Promise<string | null> {
  return value === null
    ? null
    : deps.secrets.seal(tx, { vendorId: row.vendorId }, value, connectionSecretAad(row, part));
}

async function connectionKey(deps: Deps, db: BaseDeps["db"], row: ConnectionRow): Promise<string> {
  if (row.secretEnc === null) {
    throw new AppError("stripe_key_invalid", defineMessage("this connection keeps no key"));
  }
  return deps.secrets.open(db, { vendorId: row.vendorId }, row.secretEnc, connectionSecretAad(row, "key"));
}

export async function recordConnected(
  tx: Tx,
  actor: Actor,
  row: ConnectionRow,
  at: Date,
  details: { productIds: readonly string[]; reconnected: boolean },
) {
  await recordEvent(tx, actor, {
    action: "stripe.connected",
    vendorId: row.vendorId,
    mode: row.mode,
    resellerId: row.resellerId,
    at,
    data: {
      connectionId: row.id,
      kind: row.kind,
      accountId: row.accountId,
      livemode: row.livemode,
      reconnected: details.reconnected,
      productIds: [...details.productIds],
    },
  });
}

export async function assignWhenFirst(tx: Tx, row: ConnectionRow): Promise<string[]> {
  return row.resellerId === null ? assignStripeConnectionToUnassigned(tx, row, row.id) : [];
}

export async function connectWithKey(deps: Deps, principal: Principal, input: { secretKey: string }) {
  const { isSecretKey } = parseKey(input.secretKey, principal.mode);
  const accountId = await inspectKey(deps, input.secretKey, principal.mode);
  await assertAccountFree(deps.db, principal, accountId);
  const now = deps.now();
  const id = newId("stc_", now);
  const client = deps.stripe.client({ secretKey: input.secretKey });
  const side = await prepareStripeSide(deps, client, { id, kind: "api_key" });
  try {
    return await deps.db.transaction(async (tx: Tx) => {
      const ref = { vendorId: principal.vendorId, mode: principal.mode, id };
      const [row] = await tx
        .insert(stripeConnections)
        .values({
          ...ref,
          resellerId: principal.resellerId,
          kind: "api_key",
          accountId,
          secretEnc: await sealConnectionSecret(deps, tx, ref, "key", input.secretKey),
          webhookEndpointId: side.webhookEndpointId,
          webhookSecretEnc: await sealConnectionSecret(deps, tx, ref, "webhook", side.webhookSecret),
          billingPortalConfigurationId: side.billingPortalConfigurationId,
          livemode: isLiveMode(principal.mode),
          status: "active",
          connectedAt: now,
        })
        .returning();
      const created = row as ConnectionRow;
      const productIds = await assignWhenFirst(tx, created);
      await recordConnected(tx, principalActor(principal), created, now, { productIds, reconnected: false });
      return { connection: connectionView(created, productIds), warnings: isSecretKey ? ["secret_key" as const] : [] };
    });
  } catch (error) {
    await discardEndpoint(deps, client, side.webhookEndpointId);
    throw isUniqueViolation(error) ? accountInUse() : error;
  }
}

function accountMismatch(expected: string) {
  return new AppError("stripe_account_mismatch", defineMessage("this connection belongs to Stripe account {account}"), {
    account: expected,
  });
}

export async function reconnectRow(
  deps: Deps,
  actor: Actor,
  scope: ConnectionScope,
  row: ConnectionRow,
  input: { accountId: string; secretKey: string | null; client: StripeClient },
) {
  if (input.accountId !== row.accountId) {
    throw accountMismatch(row.accountId);
  }
  await assertAccountFree(deps.db, scope, row.accountId, row.id);
  const side = await prepareStripeSide(deps, input.client, row);
  const now = deps.now();
  let updated: ConnectionRow;
  try {
    updated = await deps.db.transaction(async (tx: Tx) => {
      await findConnection(tx, scope, row.id, "update");
      const [changed] = await tx
        .update(stripeConnections)
        .set({
          ...(input.secretKey === null
            ? {}
            : { secretEnc: await sealConnectionSecret(deps, tx, row, "key", input.secretKey) }),
          webhookEndpointId: side.webhookEndpointId,
          webhookSecretEnc: await sealConnectionSecret(deps, tx, row, "webhook", side.webhookSecret),
          billingPortalConfigurationId: side.billingPortalConfigurationId,
          status: "active",
          lastError: null,
        })
        .where(eq(stripeConnections.id, row.id))
        .returning();
      const current = changed as ConnectionRow;
      const productIds = await productsUsingStripeConnection(tx, current, current.id);
      await recordConnected(tx, actor, current, now, { productIds, reconnected: true });
      await requestSyncOfConnection(tx, current, now);
      return current;
    });
  } catch (error) {
    await discardEndpoint(deps, input.client, side.webhookEndpointId);
    throw isUniqueViolation(error) ? accountInUse() : error;
  }
  if (row.webhookEndpointId !== side.webhookEndpointId) {
    await discardEndpoint(deps, input.client, row.webhookEndpointId);
  }
  return updated;
}

export async function reconnectWithKey(deps: Deps, principal: Principal, row: ConnectionRow, secretKey: string | null) {
  const key = secretKey ?? (await connectionKey(deps, deps.db, row));
  const { isSecretKey } = parseKey(key, principal.mode);
  const accountId = await inspectKey(deps, key, principal.mode);
  const updated = await reconnectRow(deps, principalActor(principal), principal, row, {
    accountId,
    secretKey,
    client: deps.stripe.client({ secretKey: key }),
  });
  const productIds = await productsUsingStripeConnection(deps.db, updated, updated.id);
  return { connection: connectionView(updated, productIds), warnings: isSecretKey ? ["secret_key" as const] : [] };
}

export type StripeLostReason = "key_rejected" | "missing_permissions" | "deauthorized";

async function markConnectionLost(
  tx: Tx,
  actor: Actor,
  row: ConnectionRow,
  change: {
    status: Extract<StripeConnectionStatus, "revoked" | "error">;
    reason: StripeLostReason;
    detail?: string;
    at: Date;
  },
): Promise<string[]> {
  const lastError = change.detail ? `${change.reason}: ${change.detail}` : change.reason;
  await tx.update(stripeConnections).set({ status: change.status, lastError }).where(eq(stripeConnections.id, row.id));
  await recordEvent(tx, actor, {
    action: "stripe.connection_error",
    vendorId: row.vendorId,
    mode: row.mode,
    resellerId: row.resellerId,
    at: change.at,
    data: { connectionId: row.id, accountId: row.accountId, status: change.status, reason: change.reason },
  });
  const live = await liveSubscriptionsOf(tx, row);
  const ends = live.flatMap((subscription) => (subscription.currentPeriodEnd ? [subscription.currentPeriodEnd] : []));
  const firstEnd = ends.reduce<Date | null>((first, end) => (first === null || end < first ? end : first), null);
  await emitNotice(tx, {
    type: "stripe.connection_lost",
    vendorId: row.vendorId,
    resellerId: row.resellerId,
    mode: modeOf(row.mode),
    subject: { type: "stripe_connection", ref: row.id, name: row.accountId },
    data: {
      connectionId: row.id,
      accountId: row.accountId,
      reason: change.reason,
      subscriptions: live.length,
      firstUnsyncedEnd: firstEnd?.toISOString() ?? null,
    },
    dedupeKey: `stripe.connection_lost:${row.id}:${change.at.toISOString()}`,
    at: change.at,
  });
  const productIds = await productsUsingStripeConnection(tx, row, row.id);
  await turnOffStripeSwitchesOf(tx, actor, row, productIds, change.at);
  return productIds;
}

async function turnOffStripeSwitchesOf(tx: Tx, actor: Actor, row: ConnectionRow, productIds: string[], at: Date) {
  const mode = modeOf(row.mode);
  if (mode !== null) {
    await turnOffStripeSwitches(tx, actor, { vendorId: row.vendorId, mode, productIds, at });
  }
}

export async function revokeStripeConnection(
  deps: Pick<BaseDeps, "db" | "now">,
  ref: { vendorId: string; mode: string; id: string },
  reason: StripeLostReason,
): Promise<string[]> {
  return deps.db.transaction(async (tx: Tx) => {
    const [row] = await tx
      .select()
      .from(stripeConnections)
      .where(
        and(
          eq(stripeConnections.vendorId, ref.vendorId),
          eq(stripeConnections.mode, ref.mode),
          eq(stripeConnections.id, ref.id),
        ),
      )
      .for("update");
    if (!row || row.status === "revoked" || row.status === "disconnected") {
      return [];
    }
    return markConnectionLost(tx, { type: "system" }, row, { status: "revoked", reason, at: deps.now() });
  });
}

export async function connectionAuth(deps: Deps, db: BaseDeps["db"], row: ConnectionRow): Promise<StripeAuth> {
  if (row.kind === "api_key") {
    return { secretKey: await connectionKey(deps, db, row) };
  }
  const platform = await connectPlatformOf(deps, db, row.mode);
  if (!platform) {
    throw new AppError("stripe_connect_unavailable", defineMessage("the Connect platform of this mode is not set up"));
  }
  return { secretKey: platform.secretKey, account: row.accountId };
}

type ClientMethod = (...args: unknown[]) => Promise<unknown>;

function watchedClient(client: StripeClient, onKeyRejected: () => Promise<void>): StripeClient {
  const watched = Object.entries(client).map(([name, method]) => [
    name,
    async (...args: unknown[]) => {
      try {
        return await (method as ClientMethod)(...args);
      } catch (error) {
        if (error instanceof StripeApiError && error.status === 401) {
          await onKeyRejected();
        }
        throw error;
      }
    },
  ]);
  return Object.fromEntries(watched) as StripeClient;
}

export async function connectionClient(
  deps: Deps,
  row: ConnectionRow,
  db: BaseDeps["db"] = deps.db,
): Promise<StripeClient> {
  const client = deps.stripe.client(await connectionAuth(deps, db, row));
  if (row.kind !== "api_key") {
    return client;
  }
  return watchedClient(client, async () => {
    await revokeStripeConnection(deps, row, "key_rejected").catch((error: unknown) => {
      deps.log("stripe.revoke_failed", { connectionId: row.id, ...failureOf(error) });
    });
  });
}

type Probe = { status: "active" } | { status: "error"; missing: StripePermission[] } | { status: "revoked" };

async function probeConnection(client: StripeClient, row: ConnectionRow): Promise<Probe> {
  try {
    await client.retrieveAccount();
    const missing = row.kind === "api_key" ? await missingPermissions(client) : [];
    return missing.length > 0 ? { status: "error", missing } : { status: "active" };
  } catch (error) {
    const isRevoked =
      (error instanceof StripeApiError && (error.status === 401 || error.status === 403)) ||
      (error instanceof AppError && error.code === "stripe_key_invalid");
    if (isRevoked) {
      return { status: "revoked" };
    }
    throw stripeFailure(error);
  }
}

export async function testConnection(deps: Deps, principal: Principal, id: string) {
  const row = await findConnection(deps.db, principal, id);
  const client = deps.stripe.client(await connectionAuth(deps, deps.db, row));
  const probe = await probeConnection(client, row);
  const now = deps.now();
  const missing = probe.status === "error" ? probe.missing : [];
  const updated = await deps.db.transaction(async (tx: Tx) => {
    const current = await findConnection(tx, principal, id, "update");
    const actor = principalActor(principal);
    if (probe.status === "revoked" && current.status !== "revoked") {
      await markConnectionLost(tx, actor, current, { status: "revoked", reason: "key_rejected", at: now });
    }
    if (probe.status === "error" && current.status === "active") {
      const detail = missing.map((permission) => permission.resource).join(", ");
      await markConnectionLost(tx, actor, current, { status: "error", reason: "missing_permissions", detail, at: now });
    }
    if (probe.status === "active" && current.status === "error") {
      await tx.update(stripeConnections).set({ status: "active", lastError: null }).where(eq(stripeConnections.id, id));
      await recordConnected(tx, actor, current, now, {
        productIds: await productsUsingStripeConnection(tx, current, id),
        reconnected: true,
      });
    }
    return findConnection(tx, principal, id);
  });
  const productIds = await productsUsingStripeConnection(deps.db, updated, id);
  return {
    connection: connectionView(updated, productIds),
    isWorking: probe.status === "active",
    missing: missing.map(({ resource, access }) => ({ resource, access })),
  };
}

function subscriptionView(subscription: LiveSubscription) {
  return {
    id: subscription.id,
    productId: subscription.productId,
    licenseId: subscription.licenseId,
    status: subscription.status,
    currentPeriodEnd: subscription.currentPeriodEnd?.toISOString() ?? null,
  };
}

function paidOrderView(order: {
  id: string;
  productId: string;
  licenseId: string | null;
  amount: number;
  currency: string;
}) {
  return {
    id: order.id,
    productId: order.productId,
    licenseId: order.licenseId,
    amount: order.amount,
    currency: order.currency,
  };
}

function paidOrdersWaiting(paid: readonly Parameters<typeof paidOrderView>[0][]) {
  return new AppError(
    "stripe_in_use",
    defineMessage(
      "{count, plural, one {# paid order is} other {# paid orders are}} still waiting for Stripe; nothing was disconnected",
    ),
    { count: paid.length },
    { orders: paid.map(paidOrderView) },
  );
}

async function cancelAtPeriodEnd(client: StripeClient, live: readonly LiveSubscription[]) {
  const outcomes = await Promise.allSettled(
    live.map((subscription) =>
      client.updateSubscription(
        subscription.stripeSubscriptionId,
        { cancel_at_period_end: true },
        `${subscription.id}:disconnect`,
      ),
    ),
  );
  return live.filter((_, index) => outcomes[index]?.status === "rejected");
}

function isGoneOnStripe(error: unknown): boolean {
  return error instanceof StripeApiError && error.status >= 400 && error.status < 500 && error.status !== 429;
}

async function isAccountShared(db: BaseDeps["db"], row: ConnectionRow): Promise<boolean> {
  const [other] = await db
    .select({ id: stripeConnections.id })
    .from(stripeConnections)
    .where(
      and(
        eq(stripeConnections.kind, "connect"),
        eq(stripeConnections.accountId, row.accountId),
        eq(stripeConnections.livemode, row.livemode),
        inArray(stripeConnections.status, ["active", "error"]),
        ne(stripeConnections.id, row.id),
      ),
    )
    .limit(1);
  return other !== undefined;
}

async function releaseOnStripe(deps: Deps, client: StripeClient, row: ConnectionRow) {
  try {
    if (row.kind === "api_key" && row.webhookEndpointId) {
      await client.deleteWebhookEndpoint(row.webhookEndpointId);
    }
    if (row.kind === "connect" && !(await isAccountShared(deps.db, row))) {
      const platform = await connectPlatformOf(deps, deps.db, row.mode);
      if (platform) {
        await deps.stripe.deauthorize(platform.secretKey, platform.clientId, row.accountId);
      }
    }
  } catch (error) {
    if (!isGoneOnStripe(error)) {
      throw stripeFailure(error);
    }
  }
}

export async function disconnectConnection(
  deps: Deps,
  principal: Principal,
  id: string,
  options: { force: boolean; confirm: string | undefined },
) {
  await assertOwnerProof(deps, principal);
  const row = await findConnection(deps.db, principal, id);
  const live = await liveSubscriptionsOf(deps.db, row);
  if (live.length > 0 && !options.force) {
    throw new AppError(
      "stripe_in_use",
      defineMessage("{count, plural, one {# live subscription uses} other {# live subscriptions use}} this connection"),
      { count: live.length },
      { subscriptions: live.map(subscriptionView) },
    );
  }
  if (options.force && options.confirm !== row.accountId) {
    throw new AppError("invalid_request", defineMessage("confirm: type the Stripe account id {account}"), {
      account: row.accountId,
    });
  }
  const client = deps.stripe.client(await connectionAuth(deps, deps.db, row));
  const checkouts = await closeOpenCheckouts(deps.db, client, row);
  if (checkouts.paid.length > 0) {
    throw paidOrdersWaiting(checkouts.paid);
  }
  const failed = await cancelAtPeriodEnd(client, live);
  if (failed.length > 0) {
    throw new AppError(
      "stripe_unavailable",
      defineMessage(
        "Stripe did not cancel {count, plural, one {# subscription} other {# subscriptions}}; nothing was disconnected",
      ),
      { count: failed.length },
      { subscriptions: failed.map(subscriptionView) },
    );
  }
  await releaseOnStripe(deps, client, row);
  const now = deps.now();
  return deps.db.transaction(async (tx: Tx) => {
    await findConnection(tx, principal, id, "update");
    const actor = principalActor(principal);
    const [changed] = await tx
      .update(stripeConnections)
      .set({
        status: "disconnected",
        secretEnc: null,
        webhookSecretEnc: null,
        webhookEndpointId: null,
        disconnectedAt: now,
      })
      .where(eq(stripeConnections.id, id))
      .returning();
    for (const order of checkouts.expired) {
      await expireOrder(tx, actor, order, now);
    }
    const canceled = await cancelSubscriptionsOfConnection(tx, actor, row, now);
    const productIds = await releaseStripeConnection(tx, row, id);
    await turnOffStripeSwitchesOf(tx, actor, row, productIds, now);
    await recordEvent(tx, actor, {
      action: "stripe.disconnected",
      vendorId: row.vendorId,
      mode: row.mode,
      resellerId: row.resellerId,
      at: now,
      data: {
        connectionId: id,
        accountId: row.accountId,
        forced: options.force,
        canceledSubscriptionIds: canceled,
        productIds,
      },
    });
    return connectionView(changed as ConnectionRow, []);
  });
}

export async function assignConnection(
  deps: Deps,
  principal: Principal,
  productId: string,
  connectionId: string | null,
) {
  const now = deps.now();
  return deps.db.transaction(async (tx: Tx) => {
    const product = await ownedProduct(tx, principal, productId);
    if (connectionId !== null) {
      const row = await findConnection(tx, principal, connectionId);
      if (row.resellerId !== null) {
        throw new AppError("not_found", CONNECTION_NOT_FOUND);
      }
    }
    const [modeRow] = await tx
      .select({ productId: productModes.productId })
      .from(productModes)
      .where(
        and(
          eq(productModes.vendorId, principal.vendorId),
          eq(productModes.productId, product.id),
          eq(productModes.mode, principal.mode),
        ),
      );
    if (!modeRow) {
      throw notFound("product");
    }
    await setStripeConnection(
      tx,
      { vendorId: principal.vendorId, productId: product.id, mode: principal.mode },
      connectionId,
    );
    await recordForPrincipal(tx, principal, {
      action: "product.updated",
      vendorId: principal.vendorId,
      productId: product.id,
      mode: principal.mode,
      at: now,
      data: { productId: product.id, stripeConnectionId: connectionId },
    });
    return { productId: product.id, mode: principal.mode, connectionId };
  });
}

export async function renewingSubscriptionsOf(deps: Pick<Deps, "db">, vendorId: string) {
  const rows = await deps.db
    .select()
    .from(stripeConnections)
    .where(
      and(
        eq(stripeConnections.vendorId, vendorId),
        eq(stripeConnections.mode, "live"),
        ne(stripeConnections.status, "disconnected"),
      ),
    );
  const connections = [];
  for (const row of rows) {
    const renewing = (await liveSubscriptionsOf(deps.db, row)).filter(
      (subscription) => !subscription.cancelAtPeriodEnd,
    );
    if (renewing.length > 0) {
      connections.push({ connection: row, renewing });
    }
  }
  return connections;
}

export async function cancelRenewingSubscriptions(deps: Deps, vendorId: string, actor: Actor): Promise<number> {
  let failed: LiveSubscription[] = [];
  let canceled = 0;
  for (const { connection, renewing } of await renewingSubscriptionsOf(deps, vendorId)) {
    if (connection.status !== "active") {
      failed = [...failed, ...renewing];
      continue;
    }
    const client = deps.stripe.client(await connectionAuth(deps, deps.db, connection));
    const rejected = await cancelAtPeriodEnd(client, renewing);
    const accepted = renewing.filter((subscription) => !rejected.includes(subscription));
    await deps.db.transaction((tx) => markCancelAtPeriodEnd(tx, actor, connection, accepted, deps.now()));
    canceled += accepted.length;
    failed = [...failed, ...rejected];
  }
  if (failed.length > 0) {
    throw new AppError(
      "stripe_unavailable",
      defineMessage(
        "Stripe did not cancel {count, plural, one {# subscription} other {# subscriptions}}; try again or disconnect Stripe",
      ),
      { count: failed.length },
      { subscriptions: failed.map(subscriptionView) },
    );
  }
  return canceled;
}

export async function cancelResellerSubscriptions(
  deps: Deps,
  reseller: { vendorId: string; mode: string; id: string },
  actor: Actor,
): Promise<number> {
  const rows = await deps.db
    .select()
    .from(stripeConnections)
    .where(
      and(
        eq(stripeConnections.vendorId, reseller.vendorId),
        eq(stripeConnections.mode, reseller.mode),
        ne(stripeConnections.status, "disconnected"),
      ),
    );
  let failed: LiveSubscription[] = [];
  let canceled = 0;
  for (const connection of rows) {
    const renewing = (await liveSubscriptionsOf(deps.db, connection, reseller.id)).filter(
      (subscription) => !subscription.cancelAtPeriodEnd,
    );
    if (renewing.length === 0) {
      continue;
    }
    if (connection.status !== "active") {
      failed = [...failed, ...renewing];
      continue;
    }
    const client = deps.stripe.client(await connectionAuth(deps, deps.db, connection));
    const rejected = await cancelAtPeriodEnd(client, renewing);
    const accepted = renewing.filter((subscription) => !rejected.includes(subscription));
    await deps.db.transaction((tx) =>
      markCancelAtPeriodEnd(tx, actor, connection, accepted, deps.now(), "reseller_ended"),
    );
    canceled += accepted.length;
    failed = [...failed, ...rejected];
  }
  if (failed.length > 0) {
    throw new AppError(
      "stripe_unavailable",
      defineMessage(
        "Stripe did not cancel {count, plural, one {# subscription} other {# subscriptions}} of the reseller; nothing was ended",
      ),
      { count: failed.length },
      { subscriptions: failed.map(subscriptionView) },
    );
  }
  return canceled;
}

export async function detachVendorConnections(
  deps: Deps,
  vendorId: string,
  actor: Actor,
  paidCheckouts: "refuse" | "abandon",
): Promise<number> {
  const rows = await deps.db
    .select()
    .from(stripeConnections)
    .where(and(eq(stripeConnections.vendorId, vendorId), ne(stripeConnections.status, "disconnected")));
  const closing = [];
  const paid = [];
  for (const row of rows) {
    if (row.status !== "active") {
      closing.push({ row, client: null, expired: [] });
      continue;
    }
    const client = deps.stripe.client(await connectionAuth(deps, deps.db, row));
    const checkouts = await closeOpenCheckouts(deps.db, client, row).catch((error: unknown) => {
      if (paidCheckouts === "refuse") {
        throw error;
      }
      deps.log("stripe.detach.checkouts_failed", { vendorId, connectionId: row.id, ...failureOf(error) });
      return { expired: [], paid: [] };
    });
    closing.push({ row, client, expired: checkouts.expired });
    paid.push(...checkouts.paid);
  }
  if (paid.length > 0 && paidCheckouts === "refuse") {
    throw paidOrdersWaiting(paid);
  }
  for (const { row, client, expired } of closing) {
    if (client) {
      await releaseOnStripe(deps, client, row);
    }
    const now = deps.now();
    await deps.db.transaction(async (tx: Tx) => {
      await tx
        .update(stripeConnections)
        .set({
          status: "disconnected",
          secretEnc: null,
          webhookSecretEnc: null,
          webhookEndpointId: null,
          disconnectedAt: now,
        })
        .where(and(eq(stripeConnections.vendorId, vendorId), eq(stripeConnections.id, row.id)));
      for (const order of expired) {
        await expireOrder(tx, actor, order, now);
      }
      const productIds = await releaseStripeConnection(tx, row, row.id);
      await turnOffStripeSwitchesOf(tx, actor, row, productIds, now);
      await recordEvent(tx, actor, {
        action: "stripe.disconnected",
        vendorId,
        mode: row.mode,
        resellerId: row.resellerId,
        at: now,
        data: {
          connectionId: row.id,
          accountId: row.accountId,
          forced: false,
          canceledSubscriptionIds: [],
          productIds,
        },
      });
    });
  }
  return rows.length;
}
