import { paymentProviders, providerEvents, providerSubscriptions } from "@marquekey/db/providers";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { and, asc, eq, ne } from "drizzle-orm";
import { principalActor, recordEvent } from "../audit/audit.service.ts";
import type { BaseDeps, Deps, Principal, Tx } from "../infra/context.ts";
import { AppError, failureOf } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { ProviderApiError, type ProviderClient } from "../infra/providers.ts";
import { assertOwnerProof } from "../sessions/sessions.service.ts";

export type ProviderRow = typeof paymentProviders.$inferSelect;
export type ProviderScope = Pick<Principal, "vendorId" | "mode" | "resellerId">;

const PROVIDER_NOT_FOUND = defineMessage("payment source not found");
const PROVIDERS_ORDER: Keyset = { sort: paymentProviders.connectedAt, id: paymentProviders.id, direction: "desc" };
const EVENTS_ORDER: Keyset = { sort: providerEvents.receivedAt, id: providerEvents.id, direction: "desc" };

export function providerSecretAad(row: Pick<ProviderRow, "vendorId" | "mode" | "id">, part: "key" | "webhook") {
  return `payment_providers:${row.vendorId}:${row.mode}:${row.id}:${part}`;
}

export function providerView(row: ProviderRow) {
  return {
    id: row.id,
    mode: row.mode,
    kind: row.kind,
    accountLabel: row.accountLabel,
    environment: row.environment,
    status: row.status,
    lastError: row.lastError,
    hasWebhookEndpoint: row.webhookEndpointId !== null,
    connectedAt: row.connectedAt.toISOString(),
    lastSweptAt: row.lastSweptAt?.toISOString() ?? null,
    deletedAt: row.deletedAt?.toISOString() ?? null,
  };
}

export function providerNotFound() {
  return new AppError("not_found", PROVIDER_NOT_FOUND);
}

function scopeWhere(scope: ProviderScope) {
  return and(eq(paymentProviders.vendorId, scope.vendorId), eq(paymentProviders.mode, scope.mode));
}

export async function findProvider(
  db: BaseDeps["db"],
  scope: ProviderScope,
  id: string,
  options: { lock?: "update"; includeDeleted?: boolean } = {},
): Promise<ProviderRow> {
  const query = db
    .select()
    .from(paymentProviders)
    .where(
      and(
        scopeWhere(scope),
        eq(paymentProviders.id, id),
        options.includeDeleted ? undefined : ne(paymentProviders.status, "deleted"),
      ),
    );
  const [row] = options.lock ? await query.for(options.lock) : await query;
  if (!row) {
    throw providerNotFound();
  }
  return row;
}

export function providerFailure(error: unknown): unknown {
  if (!(error instanceof ProviderApiError)) {
    return error;
  }
  if (error.status === 401 || error.status === 403) {
    return new AppError("provider_credentials_invalid", defineMessage("the provider rejected the API key"));
  }
  if (error.status === 0) {
    return new AppError("provider_unavailable", defineMessage("this provider cannot be reached from this server yet"));
  }
  return new AppError("provider_unavailable", defineMessage("the provider answered {status}"), {
    status: error.status,
  });
}

function assertEnvironment(account: { environment: ProviderRow["environment"] }, mode: string) {
  if ((account.environment === "sandbox") !== (mode !== "live")) {
    throw new AppError(
      "provider_mode_mismatch",
      defineMessage("this is a {environment} account and this is {mode} mode"),
      { environment: account.environment, mode },
    );
  }
}

async function readAccount(client: ProviderClient, mode: string) {
  const account = await client.readAccount().catch((error: unknown) => {
    throw providerFailure(error);
  });
  assertEnvironment(account, mode);
  return account;
}

async function sealPart(
  deps: Deps,
  tx: Tx,
  row: Pick<ProviderRow, "vendorId" | "mode" | "id">,
  part: "key" | "webhook",
  value: string,
) {
  return deps.secrets.seal(tx, { vendorId: row.vendorId }, value, providerSecretAad(row, part));
}

async function providerKey(deps: Deps, db: BaseDeps["db"], row: ProviderRow): Promise<string> {
  if (row.apiKeyEnc === null) {
    throw new AppError("provider_credentials_invalid", defineMessage("this payment source keeps no key"));
  }
  return deps.secrets.open(db, { vendorId: row.vendorId }, row.apiKeyEnc, providerSecretAad(row, "key"));
}

export async function providerClientOf(deps: Deps, row: ProviderRow): Promise<ProviderClient> {
  return deps.providers.client(row.kind, await providerKey(deps, deps.db, row));
}

function webhookUrlOf(deps: Pick<BaseDeps, "config">, id: string): string {
  return `${deps.config.MARQUEKEY_PUBLIC_URL.replace(/\/+$/, "")}/v1/providers/${id}/webhook`;
}

async function discardWebhook(deps: Pick<Deps, "log">, client: ProviderClient, webhookId: string | null) {
  if (webhookId === null) {
    return;
  }
  await client.deleteWebhook(webhookId).catch((error: unknown) => {
    deps.log("providers.webhook.discardFailed", { webhookId, ...failureOf(error) });
  });
}

export async function listProviders(deps: Pick<Deps, "db">, principal: Principal, request: PageRequest) {
  const window = await pageWindow(deps.db, request, "ppv_");
  const rows = await deps.db
    .select()
    .from(paymentProviders)
    .where(and(scopeWhere(principal), afterPosition(window, PROVIDERS_ORDER)))
    .orderBy(...orderOf(PROVIDERS_ORDER))
    .limit(window.limit + 1);
  return toPage(
    rows,
    window,
    (row) => ({ key: row.connectedAt, id: row.id }),
    (row) => providerView(row),
  );
}

export async function getProvider(deps: Pick<Deps, "db">, principal: Principal, id: string) {
  return providerView(await findProvider(deps.db, principal, id, { includeDeleted: true }));
}

export interface ProviderConnectInput {
  kind: ProviderRow["kind"];
  apiKey: string;
  webhookSecret?: string | undefined;
  accountLabel?: string | undefined;
}

export async function connectProvider(deps: Deps, principal: Principal, input: ProviderConnectInput) {
  const client = deps.providers.client(input.kind, input.apiKey);
  const account = await readAccount(client, principal.mode);
  const now = deps.now();
  const id = newId("ppv_", now);
  const registered =
    input.webhookSecret === undefined
      ? await client.createWebhook(webhookUrlOf(deps, id)).catch((error: unknown) => {
          throw providerFailure(error);
        })
      : { id: null, secret: input.webhookSecret };
  if (registered === null) {
    throw new AppError(
      "invalid_request",
      defineMessage("webhookSecret: this provider needs the secret of the webhook"),
      {},
      { setting: "webhookSecret" },
    );
  }
  try {
    return await deps.db.transaction(async (tx: Tx) => {
      const ref = { vendorId: principal.vendorId, mode: principal.mode, id };
      const [row] = await tx
        .insert(paymentProviders)
        .values({
          ...ref,
          kind: input.kind,
          accountLabel: input.accountLabel ?? account.label,
          apiKeyEnc: await sealPart(deps, tx, ref, "key", input.apiKey),
          webhookSecretEnc: await sealPart(deps, tx, ref, "webhook", registered.secret),
          webhookEndpointId: registered.id,
          environment: account.environment,
          status: "active",
          connectedAt: now,
        })
        .returning();
      const created = row as ProviderRow;
      await recordConnected(tx, principal, created, now, false);
      return providerView(created);
    });
  } catch (error) {
    await discardWebhook(deps, client, registered.id);
    throw error;
  }
}

async function recordConnected(tx: Tx, principal: Principal, row: ProviderRow, at: Date, reconnected: boolean) {
  await recordEvent(tx, principalActor(principal), {
    action: "provider.connected",
    vendorId: row.vendorId,
    mode: row.mode,
    at,
    data: {
      providerId: row.id,
      kind: row.kind,
      accountLabel: row.accountLabel,
      environment: row.environment,
      reconnected,
    },
  });
}

export interface ProviderPatchValues {
  accountLabel?: string | undefined;
  apiKey?: string | undefined;
  webhookSecret?: string | undefined;
}

const PATCH_FIELDS = ["accountLabel", "apiKey", "webhookSecret"] as const;

export async function updateProvider(deps: Deps, principal: Principal, id: string, patch: ProviderPatchValues) {
  const row = await findProvider(deps.db, principal, id);
  const account = patch.apiKey ? await readAccount(deps.providers.client(row.kind, patch.apiKey), row.mode) : null;
  const now = deps.now();
  return deps.db.transaction(async (tx: Tx) => {
    const current = await findProvider(tx, principal, id, { lock: "update" });
    const [changed] = await tx
      .update(paymentProviders)
      .set({
        ...(patch.accountLabel === undefined ? {} : { accountLabel: patch.accountLabel }),
        ...(patch.apiKey === undefined ? {} : { apiKeyEnc: await sealPart(deps, tx, current, "key", patch.apiKey) }),
        ...(patch.webhookSecret === undefined
          ? {}
          : { webhookSecretEnc: await sealPart(deps, tx, current, "webhook", patch.webhookSecret) }),
        ...(account === null ? {} : { environment: account.environment, status: "active" as const, lastError: null }),
      })
      .where(eq(paymentProviders.id, id))
      .returning();
    const updated = changed as ProviderRow;
    const changes = PATCH_FIELDS.filter((field) => patch[field] !== undefined);
    if (changes.length > 0) {
      await recordEvent(tx, principalActor(principal), {
        action: "provider.updated",
        vendorId: updated.vendorId,
        mode: updated.mode,
        at: now,
        data: { providerId: updated.id, kind: updated.kind, changes },
      });
    }
    if (account !== null) {
      await recordConnected(tx, principal, updated, now, true);
    }
    return providerView(updated);
  });
}

type Probe = { status: "active" } | { status: "revoked" };

async function probeProvider(client: ProviderClient, mode: string): Promise<Probe> {
  try {
    await readAccount(client, mode);
    return { status: "active" };
  } catch (error) {
    if (error instanceof AppError && error.code === "provider_credentials_invalid") {
      return { status: "revoked" };
    }
    throw error;
  }
}

export async function testProvider(deps: Deps, principal: Principal, id: string) {
  const row = await findProvider(deps.db, principal, id);
  const probe = await probeProvider(await providerClientOf(deps, row), row.mode);
  const now = deps.now();
  const updated = await deps.db.transaction(async (tx: Tx) => {
    const current = await findProvider(tx, principal, id, { lock: "update" });
    if (probe.status === "revoked" && current.status !== "revoked") {
      await tx
        .update(paymentProviders)
        .set({ status: "revoked", lastError: "key_rejected" })
        .where(eq(paymentProviders.id, id));
      await recordEvent(tx, principalActor(principal), {
        action: "provider.error",
        vendorId: current.vendorId,
        mode: current.mode,
        at: now,
        data: { providerId: id, kind: current.kind, status: "revoked", reason: "key_rejected" },
      });
    }
    if (probe.status === "active" && current.status !== "active") {
      await tx.update(paymentProviders).set({ status: "active", lastError: null }).where(eq(paymentProviders.id, id));
      await recordConnected(tx, principal, current, now, true);
    }
    return findProvider(tx, principal, id);
  });
  return { provider: providerView(updated), isWorking: probe.status === "active" };
}

export async function liveSubscriptionsOf(db: BaseDeps["db"], provider: Pick<ProviderRow, "id">) {
  return db
    .select({
      id: providerSubscriptions.id,
      productId: providerSubscriptions.productId,
      licenseId: providerSubscriptions.licenseId,
      status: providerSubscriptions.status,
      currentPeriodEnd: providerSubscriptions.currentPeriodEnd,
    })
    .from(providerSubscriptions)
    .where(and(eq(providerSubscriptions.providerId, provider.id), ne(providerSubscriptions.status, "canceled")))
    .orderBy(asc(providerSubscriptions.id));
}

export async function disconnectProvider(
  deps: Deps,
  principal: Principal,
  id: string,
  options: { force: boolean; confirm: string | undefined },
) {
  await assertOwnerProof(deps, principal);
  const row = await findProvider(deps.db, principal, id);
  const live = await liveSubscriptionsOf(deps.db, row);
  if (live.length > 0 && !options.force) {
    throw new AppError(
      "provider_in_use",
      defineMessage("{count, plural, one {# live subscription uses} other {# live subscriptions use}} this source"),
      { count: live.length },
      {
        subscriptions: live.map((subscription) => ({
          ...subscription,
          currentPeriodEnd: subscription.currentPeriodEnd?.toISOString() ?? null,
        })),
      },
    );
  }
  if (options.force && options.confirm !== row.accountLabel) {
    throw new AppError("invalid_request", defineMessage("confirm: type the account label {label}"), {
      label: row.accountLabel,
    });
  }
  if (row.webhookEndpointId !== null) {
    await discardWebhook(deps, await providerClientOf(deps, row), row.webhookEndpointId);
  }
  const now = deps.now();
  return deps.db.transaction(async (tx: Tx) => {
    await findProvider(tx, principal, id, { lock: "update" });
    const [changed] = await tx
      .update(paymentProviders)
      .set({
        status: "deleted",
        apiKeyEnc: null,
        webhookSecretEnc: null,
        webhookEndpointId: null,
        lastError: null,
        deletedAt: now,
      })
      .where(eq(paymentProviders.id, id))
      .returning();
    await recordEvent(tx, principalActor(principal), {
      action: "provider.disconnected",
      vendorId: row.vendorId,
      mode: row.mode,
      at: now,
      data: { providerId: id, kind: row.kind, accountLabel: row.accountLabel, forced: options.force },
    });
    return providerView(changed as ProviderRow);
  });
}

export async function listProviderCatalog(deps: Deps, principal: Principal, id: string) {
  const row = await findProvider(deps.db, principal, id);
  if (row.status !== "active") {
    throw new AppError("provider_unavailable", defineMessage("this payment source is not connected"));
  }
  const client = await providerClientOf(deps, row);
  return {
    entries: await client.listCatalog().catch((error: unknown) => {
      throw providerFailure(error);
    }),
  };
}

export function providerEventView(row: typeof providerEvents.$inferSelect) {
  return {
    id: row.id,
    providerId: row.providerId,
    eventId: row.eventId,
    type: row.type,
    receivedAt: row.receivedAt.toISOString(),
    result: row.result,
    objectRef: row.objectRef,
    purchaseRef: row.purchaseRef,
    amount: row.amount,
    currency: row.currency,
  };
}

export function assertWholeVendor(principal: Principal) {
  if (principal.productIds) {
    throw new AppError(
      "forbidden",
      defineMessage("a payment source serves every product; use a credential without a product limit"),
    );
  }
}

export async function listProviderEvents(
  deps: Pick<Deps, "db">,
  principal: Principal,
  id: string,
  request: PageRequest & { result?: (typeof providerEvents.$inferSelect)["result"] | undefined },
) {
  assertWholeVendor(principal);
  const provider = await findProvider(deps.db, principal, id, { includeDeleted: true });
  const window = await pageWindow(deps.db, request, "ppe_");
  const rows = await deps.db
    .select()
    .from(providerEvents)
    .where(
      and(
        eq(providerEvents.providerId, provider.id),
        eq(providerEvents.vendorId, provider.vendorId),
        request.result ? eq(providerEvents.result, request.result) : undefined,
        afterPosition(window, EVENTS_ORDER),
      ),
    )
    .orderBy(...orderOf(EVENTS_ORDER))
    .limit(window.limit + 1);
  return toPage(
    rows,
    window,
    (row) => ({ key: row.receivedAt, id: row.id }),
    (row) => providerEventView(row),
  );
}
