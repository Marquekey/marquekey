import type { LiveOrTest } from "@marquekey/contracts/primitives";
import { storeUrls } from "@marquekey/contracts/public";
import type { Tx } from "@marquekey/db";
import { storeSettings } from "@marquekey/db/store-settings";
import { trialRequests } from "@marquekey/db/trials";
import { TRIAL_REQUEST_TYP } from "@marquekey/format/schemas";
import { parseCompactJws } from "@marquekey/format/sign";
import { FormatError, RequestError, type TrialRequestClaims, verifyTrialRequest } from "@marquekey/format/verify";
import { defineMessage } from "@marquekey/i18n";
import { KEY_PREFIXES } from "@marquekey/platform/key-prefixes";
import { generateSecret, hashSecret } from "@marquekey/platform/secrets";
import { addMinutes, fromNumericDate, numericDate, SECONDS } from "@marquekey/platform/time";
import { and, eq, gt } from "drizzle-orm";
import { isNewSaleAllowed } from "../cloud-plans/cloud-plans.checkout.ts";
import { rateLimitAddress } from "../infra/client-ip.ts";
import type { Deps } from "../infra/context.ts";
import { withVendor } from "../infra/db.ts";
import { AppError } from "../infra/errors.ts";
import { vendorOfProduct } from "../infra/products.ts";
import { enforceRateLimit, perMinute } from "../infra/rate-limit.ts";
import { vendorSetting } from "../infra/settings.ts";
import { publicScopeOf } from "../links/links.service.ts";
import { siteBases } from "../links/links.urls.ts";
import type { StoreScope } from "../prices/prices.scope.ts";
import { storeScopeOfHost } from "../store/store.quote.ts";
import type { StoreAccess, StoreHost } from "../store-accounts/store-accounts.session.ts";
import { type TrialInstance, trialRequestNotFound } from "./trials.service.ts";

const ID_BYTES = 16;

export interface TrialSite {
  host: string;
  hostname: string;
  product: string;
  mode: LiveOrTest | undefined;
}

export interface TakenTrialRequest {
  instance: TrialInstance;
  returnUrl: string;
}

export function trialsDisabled() {
  return new AppError("trials_disabled", defineMessage("trials are turned off for this product"));
}

function storeNotFound() {
  return new AppError("not_found", defineMessage("store not found"));
}

export function trialRequestIdHash(id: string): string {
  return hashSecret(id);
}

async function trialsAreOn(deps: Deps, scope: StoreScope, host: Pick<StoreHost, "resellerId">): Promise<boolean> {
  const [row] = await deps.db
    .select({ trialsEnabled: storeSettings.trialsEnabled })
    .from(storeSettings)
    .where(
      and(
        eq(storeSettings.vendorId, scope.vendorId),
        eq(storeSettings.productId, scope.productId),
        eq(storeSettings.mode, scope.mode),
      ),
    );
  return row?.trialsEnabled === true && host.resellerId === null;
}

export async function assertTrialsOn(deps: Deps, scope: StoreScope, host: Pick<StoreHost, "resellerId">) {
  if (!(await trialsAreOn(deps, scope, host))) {
    throw trialsDisabled();
  }
}

export function rejectedRequest(error: unknown): Error {
  if (error instanceof RequestError && error.code === "expired_request") {
    return new AppError("trial_request_expired", defineMessage("the trial request is too old"));
  }
  if (error instanceof FormatError || error instanceof RequestError) {
    return new AppError("invalid_request", defineMessage("the trial request is not valid: {cause}"), {
      cause: error.code,
    });
  }
  return error instanceof Error ? error : new Error(String(error));
}

export async function offeredTrial(deps: Deps, request: TrialSite) {
  const { site, product, mode, settings } = await publicScopeOf(deps, request.hostname, request.product, request.mode);
  const isOffered = settings.storeEnabled && settings.trialsEnabled && site.resellerId === null;
  const scope = { vendorId: site.vendorId, productId: product.id, mode };
  if (!isOffered || !(await isNewSaleAllowed(deps, scope))) {
    return { scope, store: null };
  }
  const bases = await siteBases(deps, site, request.host);
  return { scope, store: storeUrls(bases.store, product.slug, mode) };
}

function audienceOf(token: string): string {
  try {
    const { payload } = parseCompactJws(token, TRIAL_REQUEST_TYP);
    return typeof payload.aud === "string" ? payload.aud : "";
  } catch (error) {
    throw rejectedRequest(error);
  }
}

async function assertRequestRules(deps: Deps, scope: StoreScope, claims: TrialRequestClaims): Promise<number> {
  const maxAge = await vendorSetting(deps.db, scope.vendorId, "trials.requestMaxAgeMinutes");
  if (numericDate(deps.now()) - claims.iat > maxAge * SECONDS.minute) {
    throw new AppError("trial_request_expired", defineMessage("the trial request is too old"));
  }
  if (new URL(claims.returnUrl).protocol !== "https:" && scope.mode !== "test") {
    throw new AppError("invalid_request", defineMessage("returnUrl: the return address must use https"));
  }
  return maxAge;
}

export async function createInstanceTrialRequest(
  base: Deps,
  input: { request: string; mode: LiveOrTest; host: string; hostname: string; ip: string },
) {
  const now = base.now();
  const window = await perMinute(base.db, "rateLimit.activatePerIpPerMinute");
  await enforceRateLimit(base.db, `instance:trial-request:${rateLimitAddress(input.ip)}`, window, now);
  const product = audienceOf(input.request);
  const { claims } = await verifyTrialRequest(input.request, { product, now: numericDate(now) }).catch(
    (error: unknown) => {
      throw rejectedRequest(error);
    },
  );
  const vendorId = await vendorOfProduct(base.db, product);
  if (vendorId === null) {
    throw storeNotFound();
  }
  const deps = await withVendor(base, vendorId);
  const { scope, store } = await offeredTrial(deps, { ...input, product, mode: input.mode });
  if (scope.vendorId !== vendorId || scope.productId !== product) {
    throw storeNotFound();
  }
  if (store === null) {
    throw trialsDisabled().withStatus(404);
  }
  const maxAge = await assertRequestRules(deps, scope, claims);
  const id = generateSecret(KEY_PREFIXES.trialRequestId.prefix, ID_BYTES);
  await deps.db.insert(trialRequests).values({
    idHash: trialRequestIdHash(id),
    vendorId,
    productId: product,
    mode: scope.mode,
    request: input.request,
    expiresAt: new Date(
      Math.min(addMinutes(now, maxAge).getTime(), addMinutes(fromNumericDate(claims.iat), maxAge).getTime()),
    ),
    createdAt: now,
  });
  return { url: store.trial(id) };
}

export async function lookupTrialRequest(
  deps: Deps,
  request: { hostname: string; slug: string; access: StoreAccess; ip: string },
  id: string,
) {
  const now = deps.now();
  const window = await perMinute(deps.db, "rateLimit.activatePerIpPerMinute");
  await enforceRateLimit(deps.db, `store:trial-request:${rateLimitAddress(request.ip)}`, window, now);
  const scope = await storeScopeOfHost(deps, request.hostname, request.slug, request.access.mode);
  const [row] = await deps.db
    .select({ request: trialRequests.request })
    .from(trialRequests)
    .where(
      and(
        eq(trialRequests.vendorId, scope.vendorId),
        eq(trialRequests.productId, scope.productId),
        eq(trialRequests.mode, scope.mode),
        eq(trialRequests.idHash, trialRequestIdHash(id)),
        gt(trialRequests.expiresAt, now),
      ),
    );
  if (!row || !(await trialsAreOn(deps, scope, { resellerId: scope.resellerId ?? null }))) {
    throw trialRequestNotFound();
  }
  const { payload } = parseCompactJws(row.request, TRIAL_REQUEST_TYP);
  return {
    returnHost: new URL(String(payload.returnUrl)).host,
    hasEmail: typeof payload.email === "string",
  };
}

export async function takeTrialRequest(
  deps: Deps,
  tx: Tx,
  scope: StoreScope,
  idHash: string,
): Promise<TakenTrialRequest | null> {
  const [row] = await tx
    .delete(trialRequests)
    .where(
      and(
        eq(trialRequests.vendorId, scope.vendorId),
        eq(trialRequests.productId, scope.productId),
        eq(trialRequests.mode, scope.mode),
        eq(trialRequests.idHash, idHash),
        gt(trialRequests.expiresAt, deps.now()),
      ),
    )
    .returning();
  if (!row) {
    return null;
  }
  const verified = await verifyTrialRequest(row.request, {
    product: scope.productId,
    now: numericDate(row.createdAt),
  }).catch(() => null);
  if (verified === null) {
    return null;
  }
  const { claims, jkt } = verified;
  return {
    instance: { jkt, request: { jwk: claims.jwk, epoch: claims.epoch, iat: claims.iat, nonce: claims.nonce } },
    returnUrl: claims.returnUrl,
  };
}
