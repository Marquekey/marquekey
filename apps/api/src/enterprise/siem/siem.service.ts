import { siemDestinations } from "@marquekey/db/enterprise/siem";
import { productModes } from "@marquekey/db/products";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { addDays } from "@marquekey/platform/time";
import { and, count, eq, inArray, sql } from "drizzle-orm";
import { recordForPrincipal } from "../../audit/audit.service.ts";
import { retentionOf } from "../../events/events.service.ts";
import type { BaseDeps, Deps, Principal } from "../../infra/context.ts";
import { AppError, notFound } from "../../infra/errors.ts";
import { OutboundError } from "../../infra/outbound-http.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../../infra/pagination.ts";
import { instanceSetting, vendorSetting } from "../../infra/settings.ts";
import type { SiemDocument } from "./siem.providers.ts";
import { SIEM_PROVIDER_ADAPTERS } from "./siem.providers.ts";
import { openSiemSecrets, type SiemDestinationRow, sendDocuments, siemSecretAad } from "./siem.send.ts";

const ORDER: Keyset = { sort: siemDestinations.createdAt, id: siemDestinations.id, direction: "desc" };
const NOT_FOUND = defineMessage("SIEM destination not found");

type Provider = keyof typeof SIEM_PROVIDER_ADAPTERS;
type Fields = Record<string, string | undefined>;

export function assertVendorWideCredential(principal: Principal) {
  if (principal.resellerId !== null || principal.productIds) {
    throw new AppError("forbidden", defineMessage("your role or scopes do not allow this action"));
  }
}

export function siemView(row: SiemDestinationRow) {
  return {
    id: row.id,
    name: row.name,
    provider: row.provider,
    config: row.config,
    eventFilter: row.eventFilter,
    productIds: row.productIds,
    status: row.status,
    lastError: row.lastError,
    lastDeliveredAt: row.lastDeliveredAt?.toISOString() ?? null,
    cursorAt: row.cursorAt?.toISOString() ?? null,
    failingSince: row.failingSince?.toISOString() ?? null,
    nextAttemptAt: row.nextAttemptAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function invalid(field: string, reason: string) {
  return new AppError(
    "siem_destination_invalid",
    defineMessage("{field}: {reason}"),
    { field, reason },
    { setting: field },
  );
}

function parsed(provider: Provider, config: Fields, secrets: Fields): { config: Fields; secrets: Fields } {
  const adapter = SIEM_PROVIDER_ADAPTERS[provider];
  const cleanConfig = adapter.configSchema.safeParse(config);
  if (!cleanConfig.success) {
    const issue = cleanConfig.error.issues[0];
    throw invalid(`config.${issue?.path.join(".") ?? ""}`.replace(/\.$/, ""), issue?.message ?? "invalid");
  }
  const cleanSecrets = adapter.secretsSchema.safeParse(secrets);
  if (!cleanSecrets.success) {
    const issue = cleanSecrets.error.issues[0];
    throw invalid(`secrets.${issue?.path.join(".") ?? ""}`.replace(/\.$/, ""), issue?.message ?? "invalid");
  }
  const problem = adapter.validate(cleanConfig.data, cleanSecrets.data);
  if (problem) {
    throw new AppError(
      "siem_destination_invalid",
      problem.message,
      { field: problem.field, ...problem.values },
      { setting: problem.field },
    );
  }
  return { config: cleanConfig.data, secrets: cleanSecrets.data };
}

async function assertTarget(deps: Deps, provider: Provider, config: Fields) {
  const allowPrivate = await instanceSetting(deps.db, "webhooks.allowPrivateTargets");
  try {
    await deps.outbound.checkTarget(SIEM_PROVIDER_ADAPTERS[provider].target(config), {
      allowPrivate,
      allowHttp: allowPrivate,
    });
  } catch (error) {
    if (error instanceof OutboundError) {
      throw invalid("config", error.message);
    }
    throw error;
  }
}

async function assertProducts(db: BaseDeps["db"], principal: Principal, productIds: string[]) {
  if (productIds.length === 0) {
    return;
  }
  const found = await db
    .selectDistinct({ id: productModes.productId })
    .from(productModes)
    .where(and(eq(productModes.vendorId, principal.vendorId), inArray(productModes.productId, productIds)));
  if (found.length !== new Set(productIds).size) {
    throw notFound("product");
  }
}

async function ownedDestination(db: BaseDeps["db"], principal: Principal, id: string, lock?: "update") {
  assertVendorWideCredential(principal);
  const query = db
    .select()
    .from(siemDestinations)
    .where(and(eq(siemDestinations.vendorId, principal.vendorId), eq(siemDestinations.id, id)));
  const [row] = lock ? await query.for(lock) : await query;
  if (!row) {
    throw new AppError("not_found", NOT_FOUND);
  }
  return row;
}

export async function listDestinations(deps: BaseDeps, principal: Principal, request: PageRequest) {
  assertVendorWideCredential(principal);
  const window = await pageWindow(deps.db, request, "siem_");
  const rows = await deps.db
    .select()
    .from(siemDestinations)
    .where(and(eq(siemDestinations.vendorId, principal.vendorId), afterPosition(window, ORDER)))
    .orderBy(...orderOf(ORDER))
    .limit(window.limit + 1);
  return toPage(rows, window, (row) => ({ key: row.createdAt, id: row.id }), siemView);
}

export async function getDestination(deps: BaseDeps, principal: Principal, id: string) {
  return siemView(await ownedDestination(deps.db, principal, id));
}

export interface DestinationInput {
  name: string;
  provider: Provider;
  config: Fields;
  secrets: Fields;
  eventFilter: string[];
  productIds: string[] | null;
}

export async function createDestination(deps: Deps, principal: Principal, input: DestinationInput) {
  assertVendorWideCredential(principal);
  const clean = parsed(input.provider, input.config, input.secrets);
  await assertTarget(deps, input.provider, clean.config);
  const now = deps.now();
  const id = newId("siem_", now);
  const secretEnc = await deps.secrets.seal(
    deps.db,
    { vendorId: principal.vendorId },
    JSON.stringify(clean.secrets),
    siemSecretAad({ id, vendorId: principal.vendorId }),
  );
  const row = await deps.db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`siem:${principal.vendorId}`}))`);
    const limit = await vendorSetting(tx, principal.vendorId, "siem.maxDestinations");
    const [counted] = await tx
      .select({ total: count() })
      .from(siemDestinations)
      .where(eq(siemDestinations.vendorId, principal.vendorId));
    if ((counted?.total ?? 0) >= limit) {
      throw new AppError(
        "siem_destination_limit_reached",
        defineMessage("this vendor already has {limit} destinations"),
        {
          limit,
        },
      );
    }
    await assertProducts(tx, principal, input.productIds ?? []);
    const [created] = await tx
      .insert(siemDestinations)
      .values({
        id,
        vendorId: principal.vendorId,
        name: input.name,
        provider: input.provider,
        config: clean.config,
        secretEnc,
        eventFilter: [...new Set(input.eventFilter)],
        productIds: input.productIds && input.productIds.length > 0 ? [...new Set(input.productIds)] : null,
        cursorAt: now,
        cursorEventId: "",
        createdAt: now,
      })
      .returning();
    if (!created) {
      throw new Error("the SIEM destination was not created");
    }
    await recordForPrincipal(tx, principal, {
      action: "siem.destination_created",
      vendorId: principal.vendorId,
      at: now,
      data: { destinationId: id, provider: input.provider },
    });
    return created;
  });
  return siemView(row);
}

export interface DestinationPatch {
  name?: string | undefined;
  config?: Fields | undefined;
  secrets?: Fields | undefined;
  eventFilter?: string[] | undefined;
  productIds?: string[] | null | undefined;
}

function patchedProducts(patch: string[] | null | undefined, current: string[] | null): string[] | null {
  if (patch === undefined) {
    return current;
  }
  return patch && patch.length > 0 ? [...new Set(patch)] : null;
}

export async function updateDestination(deps: Deps, principal: Principal, id: string, patch: DestinationPatch) {
  const before = await ownedDestination(deps.db, principal, id);
  const config = { ...(before.config as Fields), ...patch.config };
  const secrets = patch.secrets ?? (await openSiemSecrets(deps, before));
  const clean = parsed(before.provider, config, secrets);
  if (patch.config) {
    const { target } = SIEM_PROVIDER_ADAPTERS[before.provider];
    if (!patch.secrets && target(clean.config).href !== target(before.config as Fields).href) {
      throw new AppError(
        "siem_destination_invalid",
        defineMessage("secrets: changing where the events go needs the secrets again"),
        {},
        { setting: "secrets" },
      );
    }
    await assertTarget(deps, before.provider, clean.config);
  }
  const secretEnc = patch.secrets
    ? await deps.secrets.seal(
        deps.db,
        { vendorId: before.vendorId },
        JSON.stringify(clean.secrets),
        siemSecretAad(before),
      )
    : before.secretEnc;
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const locked = await ownedDestination(tx, principal, id, "update");
    if (patch.productIds) {
      await assertProducts(tx, principal, patch.productIds);
    }
    const values = {
      name: patch.name ?? locked.name,
      config: clean.config,
      secretEnc,
      eventFilter: patch.eventFilter ? [...new Set(patch.eventFilter)] : locked.eventFilter,
      productIds: patchedProducts(patch.productIds, locked.productIds),
      lockedUntil: null,
      attempts: 0,
      nextAttemptAt: null,
      failingSince: null,
      lastError: null,
    };
    const [updated] = await tx
      .update(siemDestinations)
      .set(values)
      .where(and(eq(siemDestinations.vendorId, locked.vendorId), eq(siemDestinations.id, id)))
      .returning();
    await recordForPrincipal(tx, principal, {
      action: "siem.destination_updated",
      vendorId: principal.vendorId,
      at: now,
      data: {
        destinationId: id,
        changed: [
          ...(patch.name === undefined ? [] : ["name"]),
          ...(patch.config ? ["config"] : []),
          ...(patch.secrets ? ["secrets"] : []),
          ...(patch.eventFilter ? ["eventFilter"] : []),
          ...(patch.productIds === undefined ? [] : ["productIds"]),
        ],
      },
    });
    return siemView(updated ?? locked);
  });
}

export async function deleteDestination(deps: BaseDeps, principal: Principal, id: string) {
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    const row = await ownedDestination(tx, principal, id, "update");
    await tx
      .delete(siemDestinations)
      .where(and(eq(siemDestinations.vendorId, row.vendorId), eq(siemDestinations.id, id)));
    await recordForPrincipal(tx, principal, {
      action: "siem.destination_deleted",
      vendorId: principal.vendorId,
      at: now,
      data: { destinationId: id, provider: row.provider },
    });
  });
}

export async function pauseDestination(deps: BaseDeps, principal: Principal, id: string) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const row = await ownedDestination(tx, principal, id, "update");
    const [updated] = await tx
      .update(siemDestinations)
      .set({ status: "paused", lockedUntil: null })
      .where(and(eq(siemDestinations.vendorId, row.vendorId), eq(siemDestinations.id, id)))
      .returning();
    await recordForPrincipal(tx, principal, {
      action: "siem.destination_paused",
      vendorId: principal.vendorId,
      at: now,
      data: { destinationId: id },
    });
    return siemView(updated ?? row);
  });
}

export async function resumeDestination(deps: BaseDeps, principal: Principal, id: string) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const row = await ownedDestination(tx, principal, id, "update");
    const [updated] = await tx
      .update(siemDestinations)
      .set({
        status: "active" as const,
        attempts: 0,
        nextAttemptAt: null,
        failingSince: null,
        lastError: null,
      })
      .where(and(eq(siemDestinations.vendorId, row.vendorId), eq(siemDestinations.id, id)))
      .returning();
    await recordForPrincipal(tx, principal, {
      action: "siem.destination_resumed",
      vendorId: principal.vendorId,
      at: now,
      data: { destinationId: id },
    });
    return siemView(updated ?? row);
  });
}

export async function replayDestination(deps: Deps, principal: Principal, id: string, from: Date) {
  const now = deps.now();
  const retention = (await retentionOf(deps, principal.vendorId)).visibleDays;
  if (from > now || from < addDays(now, -retention)) {
    throw new AppError("siem_replay_out_of_range", defineMessage("from: pick a date inside the last {days} days"), {
      days: retention,
    });
  }
  return deps.db.transaction(async (tx) => {
    const row = await ownedDestination(tx, principal, id, "update");
    const [updated] = await tx
      .update(siemDestinations)
      .set({
        cursorAt: from,
        cursorEventId: "",
        lockedUntil: null,
        attempts: 0,
        nextAttemptAt: null,
        failingSince: null,
        lastError: null,
      })
      .where(and(eq(siemDestinations.vendorId, row.vendorId), eq(siemDestinations.id, id)))
      .returning();
    await recordForPrincipal(tx, principal, {
      action: "siem.destination_replayed",
      vendorId: principal.vendorId,
      at: now,
      data: { destinationId: id, from: from.toISOString() },
    });
    return siemView(updated ?? row);
  });
}

export async function testDestination(deps: Deps, principal: Principal, id: string) {
  const row = await ownedDestination(deps.db, principal, id);
  const now = deps.now();
  const document: SiemDocument = {
    id: newId("evt_", now),
    type: "siem.test",
    at: now.toISOString(),
    vendorId: row.vendorId,
    productId: null,
    mode: null,
    actorType: "system",
    actorId: null,
    licenseId: null,
    customerId: null,
    resellerId: null,
    requestId: null,
    data: { test: true },
  };
  const started = performance.now();
  const outcome = await sendDocuments(deps, row, [document]);
  return {
    ok: outcome.error === null,
    status: outcome.status,
    error: outcome.error,
    durationMs: Math.round(performance.now() - started),
  };
}
