import { paymentProviders, providerEvents } from "@marquekey/db/providers";
import { defineMessage } from "@marquekey/i18n";
import { and, eq, ne } from "drizzle-orm";
import type { Deps, Principal } from "../infra/context.ts";
import { withVendor } from "../infra/db.ts";
import { AppError } from "../infra/errors.ts";
import { type ProviderClient, ProviderSignatureError, type ProviderWebhookEvent } from "../infra/providers.ts";
import { insertEvent, objectOfRef, objectRefOf, runPurchase, WAITING_RESULTS } from "./providers.flow.ts";
import {
  assertWholeVendor,
  findProvider,
  type ProviderRow,
  providerClientOf,
  providerEventView,
  providerFailure,
  providerSecretAad,
} from "./providers.service.ts";

const EVENT_NOT_FOUND = defineMessage("payment source event not found");

export interface ProviderWebhookInput {
  body: string;
  header: (name: string) => string | undefined;
}

function invalidSignature() {
  return new AppError("invalid_webhook_signature", defineMessage("the signature of the provider does not match"));
}

function verified(client: ProviderClient, input: ProviderWebhookInput, secret: string, now: Date) {
  try {
    return client.verify({ ...input, secret, now });
  } catch (error) {
    throw error instanceof ProviderSignatureError ? invalidSignature() : error;
  }
}

async function isSeen(deps: Deps, provider: ProviderRow, eventId: string): Promise<boolean> {
  const [seen] = await deps.db
    .select({ id: providerEvents.id })
    .from(providerEvents)
    .where(and(eq(providerEvents.providerId, provider.id), eq(providerEvents.eventId, eventId)));
  return seen !== undefined;
}

function recordIgnored(deps: Deps, provider: ProviderRow, event: ProviderWebhookEvent) {
  return deps.db.transaction((tx) =>
    insertEvent(deps, tx, provider, {
      eventId: event.eventId,
      type: event.type,
      result: "ignored",
      objectRef: event.object ? objectRefOf(event.object) : null,
      purchaseRef: null,
    }),
  );
}

async function handleEvent(deps: Deps, provider: ProviderRow, client: ProviderClient, event: ProviderWebhookEvent) {
  if (await isSeen(deps, provider, event.eventId)) {
    return;
  }
  const purchaseRef = event.object === null ? null : await client.purchaseRef(event.object);
  if (event.object === null || purchaseRef === null) {
    await recordIgnored(deps, provider, event);
    return;
  }
  await runPurchase(
    deps,
    provider,
    client,
    { kind: "webhook", eventId: event.eventId, type: event.type },
    { object: event.object, purchaseRef },
  );
}

export async function receiveProviderEvent(base: Deps, providerId: string, input: ProviderWebhookInput) {
  const [provider] = await base.db
    .select()
    .from(paymentProviders)
    .where(and(eq(paymentProviders.id, providerId), ne(paymentProviders.status, "deleted")));
  if (!provider?.webhookSecretEnc) {
    throw invalidSignature();
  }
  const deps = await withVendor(base, provider.vendorId);
  const secret = await deps.secrets.open(
    deps.db,
    { vendorId: provider.vendorId },
    provider.webhookSecretEnc,
    providerSecretAad(provider, "webhook"),
  );
  const client = await providerClientOf(deps, provider);
  const event = verified(client, input, secret, deps.now());
  if (event.environment !== null && event.environment !== provider.environment) {
    throw new AppError(
      "invalid_webhook_signature",
      defineMessage("the environment of this event is not the one of the payment source"),
    );
  }
  await handleEvent(deps, provider, client, event);
}

export async function retryProviderEvent(deps: Deps, principal: Principal, providerId: string, eventRowId: string) {
  assertWholeVendor(principal);
  const provider = await findProvider(deps.db, principal, providerId);
  const whereEvent = and(eq(providerEvents.providerId, provider.id), eq(providerEvents.id, eventRowId));
  const [row] = await deps.db.select().from(providerEvents).where(whereEvent);
  if (!row) {
    throw new AppError("not_found", EVENT_NOT_FOUND);
  }
  if (!WAITING_RESULTS.includes(row.result) || row.objectRef === null || row.purchaseRef === null) {
    throw new AppError("invalid_transition", defineMessage("only an event that is still waiting can be retried"));
  }
  const client = await providerClientOf(deps, provider);
  await runPurchase(
    deps,
    provider,
    client,
    { kind: "retry", rowId: row.id },
    { object: objectOfRef(row.objectRef), purchaseRef: row.purchaseRef },
  ).catch((error: unknown) => {
    throw providerFailure(error);
  });
  const [updated] = await deps.db.select().from(providerEvents).where(whereEvent);
  return providerEventView(updated ?? row);
}
