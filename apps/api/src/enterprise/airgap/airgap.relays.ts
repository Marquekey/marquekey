import { RELAY_TRAILER_START, relayExportCanon, relayTrailerSchema } from "@marquekey/contracts/instance";
import { relays } from "@marquekey/db/enterprise/airgap";
import { licenses } from "@marquekey/db/licenses";
import { decodePublicKey, verifyComposite } from "@marquekey/format/sign";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { testOrLive } from "@marquekey/platform/modes";
import { and, eq, inArray, sql } from "drizzle-orm";
import { principalActor, recordEvent } from "../../audit/audit.service.ts";
import type { Deps, Principal, TenantScope, Tx } from "../../infra/context.ts";
import { sha256Hex } from "../../infra/encoding.ts";
import { AppError } from "../../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../../infra/pagination.ts";
import { ownedProduct } from "../../infra/products.ts";
import { resellerMatches } from "../../infra/scope.ts";
import { vendorSetting } from "../../infra/settings.ts";
import { activeRoots, publicKeysOldestFirst } from "../../trust/trust.multiroot.ts";
import { type Db, eventOf, modeOf } from "../../trust/trust.service.ts";

type RelayRow = typeof relays.$inferSelect;

export interface ExportingRelay {
  id: string;
  exportedAt: Date;
  lastImportAt: Date | null;
}

export interface RelayFile {
  requests: string;
  relay: ExportingRelay | null;
}

const RELAYS_ORDER: Keyset = { sort: relays.createdAt, id: relays.id, direction: "desc" };

function invalidSignature() {
  return new AppError(
    "relay_signature_invalid",
    defineMessage("the batch is not signed by a relay of this product and mode"),
  );
}

function viewOf(row: RelayRow) {
  return {
    id: row.id,
    productId: row.productId,
    name: row.name,
    licenseIds: row.licenseIds,
    publicKey: row.publicKey,
    lastImportAt: row.lastImportAt?.toISOString() ?? null,
    lastExportAt: row.lastExportAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

async function assertLicensesOf(tx: Tx, principal: Principal, scope: TenantScope, ids: readonly string[]) {
  const unique = [...new Set(ids)];
  if (unique.length === 0) {
    return;
  }
  const rows = await tx
    .select({ id: licenses.id })
    .from(licenses)
    .where(
      and(
        eq(licenses.vendorId, scope.vendorId),
        eq(licenses.productId, scope.productId),
        eq(licenses.mode, scope.mode),
        resellerMatches(licenses.resellerId, principal),
        inArray(licenses.id, unique),
      ),
    );
  if (rows.length !== unique.length) {
    throw new AppError("not_found", defineMessage("license not found"));
  }
}

function assertStrictRelayKey(publicKey: string) {
  try {
    decodePublicKey(`mk_pub_test_${publicKey}`);
  } catch {
    throw new AppError(
      "invalid_request",
      defineMessage("publicKey: the Ed25519 half of this key is not a valid public key"),
      {},
      { setting: "publicKey" },
    );
  }
}

export async function createRelay(
  deps: Deps,
  principal: Principal,
  input: { productId: string; name: string; publicKey: string; licenseIds: string[] },
) {
  assertStrictRelayKey(input.publicKey);
  const product = await ownedProduct(deps.db, principal, input.productId);
  const scope = { vendorId: principal.vendorId, productId: product.id, mode: principal.mode };
  await modeOf(deps.db, scope, "none");
  const now = deps.now();
  const id = newId("rly_", now);
  return deps.db.transaction(async (tx) => {
    await assertLicensesOf(tx, principal, scope, input.licenseIds);
    const [row] = await tx
      .insert(relays)
      .values({
        id,
        ...scope,
        name: input.name,
        licenseIds: [...new Set(input.licenseIds)],
        publicKey: input.publicKey,
        createdAt: now,
      })
      .onConflictDoNothing({ target: [relays.vendorId, relays.productId, relays.mode, relays.kid] })
      .returning();
    if (!row) {
      throw new AppError("relay_key_taken", defineMessage("another relay is registered with this public key"));
    }
    await recordEvent(tx, principalActor(principal), {
      action: "relay.registered",
      ...eventOf(scope, now),
      data: { relayId: id, name: input.name },
    });
    return viewOf(row);
  });
}

function visibleRelays(principal: Principal) {
  const ids = principal.productIds;
  return and(
    eq(relays.vendorId, principal.vendorId),
    eq(relays.mode, principal.mode),
    ids ? inArray(relays.productId, [...ids]) : undefined,
  );
}

export async function listRelays(
  deps: Deps,
  principal: Principal,
  request: PageRequest & { productId?: string | undefined },
) {
  const window = await pageWindow(deps.db, request, "rly_");
  const rows = await deps.db
    .select()
    .from(relays)
    .where(
      and(
        visibleRelays(principal),
        request.productId === undefined ? undefined : eq(relays.productId, request.productId),
        afterPosition(window, RELAYS_ORDER),
      ),
    )
    .orderBy(...orderOf(RELAYS_ORDER))
    .limit(window.limit + 1);
  return toPage(rows, window, (row) => ({ key: row.createdAt, id: row.id }), viewOf);
}

export async function relayConfig(deps: Deps, principal: Principal, id: string) {
  const [row] = await deps.db
    .select()
    .from(relays)
    .where(and(visibleRelays(principal), eq(relays.id, id)));
  if (!row) {
    throw new AppError("not_found", defineMessage("relay not found"));
  }
  const { vendorId, productId } = row;
  const { mode } = principal;
  const modeRow = await modeOf(deps.db, { vendorId, productId, mode }, "none");
  const roots = await activeRoots(deps.db, { vendorId, productId, mode }, modeRow);
  return {
    relayId: row.id,
    productId,
    mode,
    documentMode: testOrLive(mode),
    licenseIds: row.licenseIds,
    publicKey: row.publicKey,
    roots: publicKeysOldestFirst(roots),
    renewSeconds: await vendorSetting(deps.db, vendorId, "airgapped.relayRenewSeconds"),
    warnSeconds: await vendorSetting(deps.db, vendorId, "airgapped.relayWarnSeconds"),
    requestMaxAgeSeconds: await vendorSetting(deps.db, vendorId, "offline.requestMaxAgeSeconds"),
    maxInstances: await vendorSetting(deps.db, vendorId, "airgapped.relayMaxInstances"),
    batchMaxRequests: await vendorSetting(deps.db, vendorId, "airgapped.batchMaxRequests"),
  };
}

function trailerOf(text: string) {
  try {
    return relayTrailerSchema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}

async function isSignedBy(publicKey: string, message: string, signature: string): Promise<boolean> {
  try {
    await verifyComposite(publicKey, "relay-batch:v1", new TextEncoder().encode(message), signature);
    return true;
  } catch {
    return false;
  }
}

export async function relayFileOf(db: Db, scope: TenantScope, file: string): Promise<RelayFile> {
  const end = file.trimEnd();
  const start = end.lastIndexOf("\n") + 1;
  if (!end.startsWith(RELAY_TRAILER_START, start)) {
    return { requests: file, relay: null };
  }
  const trailer = trailerOf(end.slice(start));
  if (!trailer) {
    throw invalidSignature();
  }
  const requests = file.slice(0, start);
  const [row] = await db
    .select({ id: relays.id, publicKey: relays.publicKey })
    .from(relays)
    .where(
      and(
        eq(relays.id, trailer.relay),
        eq(relays.vendorId, scope.vendorId),
        eq(relays.productId, scope.productId),
        eq(relays.mode, scope.mode),
      ),
    );
  const canon = relayExportCanon(trailer, await sha256Hex(requests));
  if (!row || !(await isSignedBy(row.publicKey, canon, trailer.signature))) {
    throw invalidSignature();
  }
  return {
    requests,
    relay: {
      id: row.id,
      exportedAt: new Date(trailer.exportedAt),
      lastImportAt: trailer.lastImportAt ? new Date(trailer.lastImportAt) : null,
    },
  };
}

export async function recordRelayExport(tx: Tx, scope: TenantScope, relay: ExportingRelay) {
  const { exportedAt, lastImportAt } = relay;
  await tx
    .update(relays)
    .set({
      lastExportAt: sql`greatest(${relays.lastExportAt}, ${exportedAt.toISOString()}::timestamptz)`,
      ...(lastImportAt
        ? { lastImportAt: sql`greatest(${relays.lastImportAt}, ${lastImportAt.toISOString()}::timestamptz)` }
        : {}),
    })
    .where(
      and(
        eq(relays.id, relay.id),
        eq(relays.vendorId, scope.vendorId),
        eq(relays.productId, scope.productId),
        eq(relays.mode, scope.mode),
      ),
    );
}
