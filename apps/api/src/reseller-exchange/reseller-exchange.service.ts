import { resellerExchange } from "@marquekey/db/reseller-exchange";
import { roots } from "@marquekey/db/trust";
import { defineMessage } from "@marquekey/i18n";
import { KEY_PREFIXES } from "@marquekey/platform/key-prefixes";
import { rootKidOf } from "@marquekey/root-signing";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { recordEvent } from "../audit/audit.service.ts";
import { type Actor, actorOf, type Deps, type Principal, scopeOf, type TenantScope } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { OutboundError } from "../infra/outbound-http.ts";
import { ownedProduct } from "../infra/products.ts";
import { readSettings } from "../infra/settings.ts";
import { assertOwnerProof } from "../sessions/sessions.service.ts";
import { installableKeyOf, storeInstalledCertificate } from "../trust/trust.certificates.ts";
import { vendorCertificates } from "../trust/trust.multiroot.ts";
import { eventOf, modeOf, sealFor } from "../trust/trust.service.ts";

type ExchangeRow = typeof resellerExchange.$inferSelect;

const SYSTEM = { type: "system" } as const;
const CERTIFICATE_PATH = "/v1/reseller-exchange/certificate";

const ExchangeResponse = z.object({
  resellerId: z.string(),
  productId: z.string(),
  mode: z.string(),
  kid: z.string(),
  certificate: z.string(),
  exp: z.iso.datetime(),
  certificates: z
    .array(
      z.object({
        rootKid: z.string(),
        minVersion: z.string().nullable(),
        certificate: z.string(),
        exp: z.iso.datetime(),
      }),
    )
    .optional(),
});

type ExchangeCertificate = z.infer<typeof ExchangeResponse>;

class ExchangeFailure extends Error {}

export function exchangeTokenAad(scope: TenantScope): string {
  return `reseller_exchange:${scope.vendorId}:${scope.productId}:${scope.mode}`;
}

function exchangeWhere(scope: TenantScope) {
  return and(
    eq(resellerExchange.vendorId, scope.vendorId),
    eq(resellerExchange.productId, scope.productId),
    eq(resellerExchange.mode, scope.mode),
  );
}

function exchangeView(row: ExchangeRow) {
  return {
    productId: row.productId,
    mode: row.mode,
    url: row.url,
    resellerId: row.remoteResellerId,
    lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
    lastError: row.lastError,
  };
}

export function serverOriginOf(deps: Pick<Deps, "outbound">, value: string): string | null {
  const url = URL.parse(value);
  const isAllowed = url !== null && (url.protocol === "https:" || deps.outbound.allowsPlainHttp(url));
  if (!url || !isAllowed || url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    return null;
  }
  return url.origin;
}

function vendorOriginOf(deps: Deps, value: string): string {
  const origin = serverOriginOf(deps, value);
  if (origin === null) {
    throw new AppError(
      "invalid_request",
      defineMessage("url: enter the base address of the vendor server, like https://licenses.example.com"),
      {},
      { setting: "url" },
    );
  }
  return origin;
}

function principalScope(principal: Principal, productId: string): TenantScope {
  return scopeOf({ vendorId: principal.vendorId, productId, mode: principal.mode });
}

async function rowOf(db: Deps["db"], scope: TenantScope) {
  const [row] = await db.select().from(resellerExchange).where(exchangeWhere(scope));
  if (!row) {
    throw new AppError("not_found", defineMessage("this product has no exchange with the server of its vendor"));
  }
  return row;
}

export async function getExchange(deps: Deps, principal: Principal, productId: string) {
  await ownedProduct(deps.db, principal, productId);
  return exchangeView(await rowOf(deps.db, principalScope(principal, productId)));
}

export async function configureExchange(
  deps: Deps,
  principal: Principal,
  productId: string,
  input: { url: string; token: string },
) {
  await assertOwnerProof(deps, principal);
  const scope = principalScope(principal, productId);
  const url = vendorOriginOf(deps, input.url);
  if (!input.token.startsWith(KEY_PREFIXES.resellerExchangeToken.prefix)) {
    throw new AppError(
      "invalid_request",
      defineMessage("token: paste the exchange token the vendor gave you"),
      {},
      { setting: "token" },
    );
  }
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    await ownedProduct(tx, principal, productId);
    const mode = await modeOf(tx, scope, "update");
    if (mode.packageGeneratedAt === null) {
      throw new AppError("invalid_request", defineMessage("import the package of this product first"));
    }
    const tokenEnc = await sealFor(deps, tx, scope.vendorId, input.token, exchangeTokenAad(scope));
    const values = { url, tokenEnc, remoteResellerId: null, lastSyncedAt: null, lastError: null, updatedAt: now };
    await tx
      .insert(resellerExchange)
      .values({ ...scope, ...values, createdAt: now })
      .onConflictDoUpdate({
        target: [resellerExchange.vendorId, resellerExchange.productId, resellerExchange.mode],
        set: values,
      });
    await recordEvent(tx, actorOf(principal), {
      action: "reseller_exchange.configured",
      ...eventOf(scope, now),
      data: { url },
    });
  });
  return exchangeView(await rowOf(deps.db, scope));
}

async function fetchCertificate(deps: Deps, row: ExchangeRow, scope: TenantScope): Promise<ExchangeCertificate> {
  const token = await deps.secrets.open(deps.db, { vendorId: row.vendorId }, row.tokenEnc, exchangeTokenAad(scope));
  const settings = await readSettings(deps.db, ["webhooks.timeoutSeconds", "webhooks.allowPrivateTargets"]);
  const response = await deps.outbound.fetch(new URL(CERTIFICATE_PATH, row.url), {
    headers: { authorization: `Bearer ${token}`, accept: "application/json" },
    timeoutMs: settings["webhooks.timeoutSeconds"] * 1000,
    allowPrivate: settings["webhooks.allowPrivateTargets"],
  });
  if (!response.ok) {
    throw new ExchangeFailure(`http_${response.status}`);
  }
  const parsed = ExchangeResponse.safeParse(await response.json().catch(() => null));
  if (!parsed.success || parsed.data.productId !== scope.productId || parsed.data.mode !== scope.mode) {
    throw new ExchangeFailure("invalid_response");
  }
  return parsed.data;
}

async function installFetched(deps: Deps, actor: Actor, scope: TenantScope, fetched: ExchangeCertificate) {
  return deps.db.transaction(async (tx) => {
    const key = await installableKeyOf(tx, scope, fetched.kid);
    if (!key) {
      throw new ExchangeFailure("unknown_issuer");
    }
    const known = await tx
      .select()
      .from(roots)
      .where(and(eq(roots.vendorId, scope.vendorId), eq(roots.productId, scope.productId), eq(roots.mode, scope.mode)));
    const kids = new Map(await Promise.all(known.map(async (row) => [await rootKidOf(row.publicKey), row] as const)));
    const stored = await vendorCertificates(tx, scope, fetched.kid);
    let installed = false;
    let isRootMissing = false;
    for (const entry of fetched.certificates ?? [{ ...fetched, rootKid: null, minVersion: null }]) {
      const root = entry.rootKid === null ? null : kids.get(entry.rootKid);
      if (root === undefined || (root !== null && root.status !== "active")) {
        isRootMissing = true;
        continue;
      }
      if (root !== null && root.minVersion !== entry.minVersion) {
        await tx.update(roots).set({ minVersion: entry.minVersion }).where(eq(roots.id, root.id));
      }
      const current = stored.find((row) => root === null || row.rootId === root.id);
      if (!current || (current.token !== entry.certificate && current.exp < new Date(entry.exp))) {
        await storeInstalledCertificate(deps, tx, actor, scope, { key, token: entry.certificate });
        installed = true;
      }
    }
    return { installed, isRootMissing };
  });
}

function failureCode(error: unknown): string {
  if (error instanceof ExchangeFailure) {
    return error.message;
  }
  return error instanceof OutboundError || error instanceof AppError ? error.code : "internal_error";
}

export async function syncExchangeRow(deps: Deps, row: ExchangeRow, actor: Actor = SYSTEM) {
  const scope = scopeOf(row);
  const now = deps.now();
  let installed = false;
  let lastError: string | null = null;
  let remoteResellerId = row.remoteResellerId;
  try {
    const fetched = await fetchCertificate(deps, row, scope);
    remoteResellerId = fetched.resellerId;
    const outcome = await installFetched(deps, actor, scope, fetched);
    installed = outcome.installed;
    lastError = outcome.isRootMissing ? "root_unknown" : null;
  } catch (error) {
    lastError = failureCode(error);
    deps.log("reseller_exchange.sync_failed", {
      vendorId: row.vendorId,
      productId: row.productId,
      mode: row.mode,
      error: lastError,
    });
  }
  await deps.db
    .update(resellerExchange)
    .set({ remoteResellerId, lastError, updatedAt: now, ...(lastError === null ? { lastSyncedAt: now } : {}) })
    .where(exchangeWhere(scope));
  return installed;
}

export async function syncExchange(deps: Deps, principal: Principal, productId: string) {
  await ownedProduct(deps.db, principal, productId);
  const scope = principalScope(principal, productId);
  const installed = await syncExchangeRow(deps, await rowOf(deps.db, scope), actorOf(principal));
  return { ...exchangeView(await rowOf(deps.db, scope)), installed };
}

export async function exchangeResellerId(db: Deps["db"], scope: TenantScope): Promise<string | null> {
  const [row] = await db
    .select({ remoteResellerId: resellerExchange.remoteResellerId })
    .from(resellerExchange)
    .where(exchangeWhere(scope));
  return row?.remoteResellerId ?? null;
}

export async function syncAllExchanges(deps: Deps) {
  const rows = await deps.db.select().from(resellerExchange);
  for (const row of rows) {
    await syncExchangeRow(deps, row);
  }
}
