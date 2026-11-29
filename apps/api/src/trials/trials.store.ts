import type { LiveOrTest } from "@marquekey/contracts/primitives";
import { storeUrls } from "@marquekey/contracts/public";
import { licenses } from "@marquekey/db/licenses";
import { storeSettings } from "@marquekey/db/store-settings";
import { trials } from "@marquekey/db/trials";
import { FormatError, RequestError, verifyTrialRequest } from "@marquekey/format/verify";
import { defineMessage } from "@marquekey/i18n";
import { numericDate, SECONDS } from "@marquekey/platform/time";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { assertNewSaleAllowed, isNewSaleAllowed } from "../cloud-plans/cloud-plans.checkout.ts";
import type { Deps } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { vendorSetting } from "../infra/settings.ts";
import { publicScopeOf } from "../links/links.service.ts";
import { siteBases } from "../links/links.urls.ts";
import type { StoreScope } from "../prices/prices.scope.ts";
import { storeScopeOfHost } from "../store/store.quote.ts";
import { companyOfBuyer, linkedContacts } from "../store-accounts/store-accounts.service.ts";
import {
  assertStoreOrigin,
  requireStoreCustomer,
  type StoreAccess,
  type StoreHost,
  storeHostOf,
} from "../store-accounts/store-accounts.session.ts";
import {
  assertExtendable,
  extendTrialIn,
  extensionLimit,
  lockTrialOf,
  startTrial,
  type TrialInstance,
  trialDaysOf,
} from "./trials.service.ts";

export interface StoreTrialRequest {
  hostname: string;
  access: StoreAccess;
  origin: string | undefined;
  ip: string;
  cookieOf: (mode: LiveOrTest) => string | undefined;
}

export interface StoreTrialInput {
  request?: string | undefined;
  customerId?: string | undefined;
  companyName?: string | undefined;
}

function trialsDisabled() {
  return new AppError("trials_disabled", defineMessage("trials are turned off for this product"));
}

async function assertTrialsOn(deps: Deps, scope: StoreScope, host: Pick<StoreHost, "resellerId">) {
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
  if (!row?.trialsEnabled || host.resellerId !== null) {
    throw trialsDisabled();
  }
}

function rejectedRequest(error: unknown): Error {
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

async function verifiedRequest(deps: Deps, scope: StoreScope, token: string) {
  const now = numericDate(deps.now());
  const verified = await verifyTrialRequest(token, { product: scope.productId, now }).catch((error: unknown) => {
    throw rejectedRequest(error);
  });
  const { claims } = verified;
  const maxAge = await vendorSetting(deps.db, scope.vendorId, "trials.requestMaxAgeMinutes");
  if (now - claims.iat > maxAge * SECONDS.minute) {
    throw new AppError("trial_request_expired", defineMessage("the trial request is too old"));
  }
  if (new URL(claims.returnUrl).protocol !== "https:" && scope.mode !== "test") {
    throw new AppError("invalid_request", defineMessage("returnUrl: the return address must use https"));
  }
  const instance: TrialInstance = {
    jkt: verified.jkt,
    request: { jwk: claims.jwk, epoch: claims.epoch, iat: claims.iat, nonce: claims.nonce },
  };
  return { instance, returnUrl: claims.returnUrl };
}

export async function startStoreTrial(
  deps: Deps,
  request: StoreTrialRequest & { slug: string },
  input: StoreTrialInput,
) {
  const scope = await storeScopeOfHost(deps, request.hostname, request.slug, request.access.mode);
  const host = await storeHostOf(deps, request.hostname, request.access);
  assertStoreOrigin(host, request.origin);
  const buyer = await requireStoreCustomer(deps, host, request.cookieOf(host.mode));
  if (buyer.emailVerifiedAt === null) {
    throw new AppError("forbidden", defineMessage("verify your email before you start a trial"));
  }
  await assertTrialsOn(deps, scope, host);
  await assertNewSaleAllowed(deps, scope);
  const fromProduct = input.request === undefined ? null : await verifiedRequest(deps, scope, input.request);
  const started = await startTrial(deps, {
    scope: { ...scope, resellerId: null },
    customerOf: (tx) => companyOfBuyer(tx, deps, host, buyer, input),
    storeCustomerId: buyer.id,
    source: fromProduct === null ? "store" : "instance",
    instance: fromProduct?.instance ?? null,
    ip: request.ip,
    recipientEmail: buyer.email,
    actor: { type: "store_customer", id: buyer.id },
  });
  const { trial } = started;
  return {
    isCreated: started.isCreated,
    body: {
      trialId: trial.id,
      licenseId: trial.licenseId,
      endsAt: trial.endsAt.toISOString(),
      returnUrl: fromProduct?.returnUrl ?? null,
    },
  };
}

export async function extendOwnTrial(deps: Deps, request: Omit<StoreTrialRequest, "ip">, trialId: string) {
  const host = await storeHostOf(deps, request.hostname, request.access);
  assertStoreOrigin(host, request.origin);
  const buyer = await requireStoreCustomer(deps, host, request.cookieOf(host.mode));
  const managed = (await linkedContacts(deps.db, host, buyer.email))
    .filter((contact) => contact.portalRole === "manager")
    .map((contact) => contact.customerId);
  const days = await vendorSetting(deps.db, host.vendorId, "trials.selfExtensionDays");
  const windowDays = await vendorSetting(deps.db, host.vendorId, "trials.selfExtensionWindowDays");
  const now = deps.now();
  const extended = await deps.db.transaction(async (tx) => {
    const found = await lockTrialOf(
      tx,
      and(
        eq(trials.vendorId, host.vendorId),
        eq(trials.mode, host.mode),
        host.productId === null ? undefined : eq(trials.productId, host.productId),
        eq(trials.id, trialId),
        managed.length === 0 ? sql`false` : inArray(trials.customerId, managed),
      ),
    );
    assertExtendable(found);
    const isLate = now.getTime() - found.trial.endsAt.getTime() >= windowDays * SECONDS.day * 1000;
    if (found.trial.selfExtendedAt !== null || days === 0 || isLate) {
      throw extensionLimit(0);
    }
    return extendTrialIn(deps, tx, found, {
      seconds: days * SECONDS.day,
      by: "customer",
      actor: { type: "store_customer", id: buyer.id },
    });
  });
  return { trialId: extended.id, licenseId: extended.licenseId, endsAt: extended.endsAt.toISOString() };
}

export async function trialAvailability(
  deps: Deps,
  request: { host: string; hostname: string; product: string; mode: LiveOrTest | undefined },
) {
  const { site, product, mode, settings } = await publicScopeOf(deps, request.hostname, request.product, request.mode);
  const isOffered = settings.storeEnabled && settings.trialsEnabled && site.resellerId === null;
  if (!isOffered || !(await isNewSaleAllowed(deps, { vendorId: site.vendorId, mode }))) {
    return { available: false, days: null, url: null };
  }
  const bases = await siteBases(deps, site, request.host);
  return {
    available: true,
    days: await trialDaysOf(deps.db, { vendorId: site.vendorId, productId: product.id, mode }),
    url: `${storeUrls(bases.store, product.slug, mode).plans}/trial`,
  };
}

export async function listOwnTrials(deps: Deps, request: Omit<StoreTrialRequest, "ip" | "origin">) {
  const host = await storeHostOf(deps, request.hostname, request.access);
  const buyer = await requireStoreCustomer(deps, host, request.cookieOf(host.mode));
  const managed = (await linkedContacts(deps.db, host, buyer.email))
    .filter((contact) => contact.portalRole === "manager")
    .map((contact) => contact.customerId);
  if (managed.length === 0) {
    return { data: [] };
  }
  const days = await vendorSetting(deps.db, host.vendorId, "trials.selfExtensionDays");
  const windowDays = await vendorSetting(deps.db, host.vendorId, "trials.selfExtensionWindowDays");
  const now = deps.now();
  const rows = await deps.db
    .select({ trial: trials, licenseStatus: licenses.status })
    .from(trials)
    .innerJoin(
      licenses,
      and(
        eq(licenses.vendorId, trials.vendorId),
        eq(licenses.productId, trials.productId),
        eq(licenses.mode, trials.mode),
        eq(licenses.id, trials.licenseId),
      ),
    )
    .where(
      and(
        eq(trials.vendorId, host.vendorId),
        eq(trials.mode, host.mode),
        host.productId === null ? undefined : eq(trials.productId, host.productId),
        inArray(trials.customerId, managed),
      ),
    )
    .orderBy(desc(trials.createdAt), desc(trials.id));
  return {
    data: rows.map(({ trial, licenseStatus }) => {
      const isLate = now.getTime() - trial.endsAt.getTime() >= windowDays * SECONDS.day * 1000;
      return {
        id: trial.id,
        licenseId: trial.licenseId,
        endsAt: trial.endsAt.toISOString(),
        convertedAt: trial.convertedAt?.toISOString() ?? null,
        selfExtendedAt: trial.selfExtendedAt?.toISOString() ?? null,
        extensionDays: days,
        canExtend:
          trial.convertedAt === null &&
          licenseStatus !== "revoked" &&
          trial.selfExtendedAt === null &&
          days > 0 &&
          !isLate,
      };
    }),
  };
}
