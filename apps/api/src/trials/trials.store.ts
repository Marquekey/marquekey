import type { LiveOrTest } from "@marquekey/contracts/primitives";
import { licenses } from "@marquekey/db/licenses";
import { trials } from "@marquekey/db/trials";
import { defineMessage } from "@marquekey/i18n";
import { SECONDS } from "@marquekey/platform/time";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { assertNewSaleAllowed } from "../cloud-plans/cloud-plans.checkout.ts";
import type { Deps } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { vendorSetting } from "../infra/settings.ts";
import { storeScopeOfHost } from "../store/store.quote.ts";
import { companyOfBuyer, linkedContacts } from "../store-accounts/store-accounts.service.ts";
import {
  assertStoreOrigin,
  requireStoreCustomer,
  type StoreAccess,
  storeHostOf,
} from "../store-accounts/store-accounts.session.ts";
import {
  assertTrialsOn,
  offeredTrial,
  type TrialSite,
  takeTrialRequest,
  trialRequestIdHash,
} from "./trials.requests.ts";
import {
  assertExtendable,
  extendTrialIn,
  extensionLimit,
  lockTrialOf,
  startTrial,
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
  requestId?: string | undefined;
  customerId?: string | undefined;
  companyName?: string | undefined;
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
  const { requestId } = input;
  const started = await startTrial(deps, {
    scope: { ...scope, resellerId: null },
    customerOf: (tx) => companyOfBuyer(tx, deps, host, buyer, input),
    storeCustomerId: buyer.id,
    source: requestId === undefined ? "store" : "instance",
    instance: null,
    request:
      requestId === undefined
        ? null
        : {
            idHash: trialRequestIdHash(requestId),
            take: (tx) => takeTrialRequest(deps, tx, scope, trialRequestIdHash(requestId)),
          },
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
      returnUrl: started.returnUrl,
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

export async function trialAvailability(deps: Deps, request: TrialSite) {
  const { scope, store } = await offeredTrial(deps, request);
  if (store === null) {
    return { available: false, days: null, url: null };
  }
  return { available: true, days: await trialDaysOf(deps.db, scope), url: `${store.plans}/trial` };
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
