import { licenses } from "@marquekey/db/licenses";
import { trials } from "@marquekey/db/trials";
import { defineMessage } from "@marquekey/i18n";
import { SECONDS } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { principalActor } from "../audit/audit.service.ts";
import { customerForLicense } from "../customers/customers.service.ts";
import type { BaseDeps, Deps, Principal } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { ownedProduct } from "../infra/products.ts";
import { vendorSetting } from "../infra/settings.ts";
import { convertTrialLicense } from "../licenses/licenses.trial.ts";
import { visibleLicenses } from "../licenses/licenses.view.ts";
import {
  assertExtendable,
  extendTrialIn,
  extensionLimit,
  lockTrialOf,
  markTrialConverted,
  startTrial,
  trialView,
} from "./trials.service.ts";

const TRIALS_ORDER: Keyset = { sort: trials.createdAt, id: trials.id, direction: "desc" };

function visibleTrial(principal: Principal, id: string) {
  return and(visibleLicenses(principal), eq(trials.id, id));
}

export async function createSalesTrial(
  deps: Deps,
  principal: Principal,
  input: { productId: string; customerId: string; instance?: string | undefined },
) {
  const product = await ownedProduct(deps.db, principal, input.productId);
  const started = await startTrial(deps, {
    scope: {
      vendorId: product.vendorId,
      productId: product.id,
      mode: principal.mode,
      resellerId: principal.resellerId,
    },
    customerOf: async (tx) => (await customerForLicense(tx, principal, input.customerId)).id,
    storeCustomerId: null,
    source: "sales",
    instance: input.instance === undefined ? null : { jkt: input.instance, request: null },
    ip: null,
    recipientEmail: null,
    actor: principalActor(principal),
  });
  return { trial: trialView(started.trial), licenseKey: started.licenseKey as string };
}

export async function listTrials(
  deps: BaseDeps,
  principal: Principal,
  request: PageRequest & { productId?: string | undefined },
) {
  const window = await pageWindow(deps.db, request, "trl_");
  const rows = await deps.db
    .select({ trial: trials })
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
        visibleLicenses(principal),
        request.productId ? eq(trials.productId, request.productId) : undefined,
        afterPosition(window, TRIALS_ORDER),
      ),
    )
    .orderBy(...orderOf(TRIALS_ORDER))
    .limit(window.limit + 1);
  return toPage(
    rows.map((row) => row.trial),
    window,
    (row) => ({ key: row.createdAt, id: row.id }),
    trialView,
  );
}

export async function extendTrialBySales(deps: Deps, principal: Principal, id: string, seconds: number) {
  const maxDays = await vendorSetting(deps.db, principal.vendorId, "trials.salesMaxExtensionDays");
  return deps.db.transaction(async (tx) => {
    const found = await lockTrialOf(tx, visibleTrial(principal, id));
    assertExtendable(found);
    const remaining = Math.max(0, maxDays * SECONDS.day - found.trial.salesExtendedSeconds);
    if (seconds > remaining) {
      throw extensionLimit(remaining);
    }
    return trialView(await extendTrialIn(deps, tx, found, { seconds, by: "sales", actor: principalActor(principal) }));
  });
}

export async function convertTrial(
  deps: Deps,
  principal: Principal,
  id: string,
  input: { planId: string; contractEndsAt?: string | undefined },
) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const found = await lockTrialOf(tx, visibleTrial(principal, id));
    if (found.trial.convertedAt !== null) {
      throw new AppError("invalid_transition", defineMessage("the trial was already converted"));
    }
    const actor = principalActor(principal);
    const contractEndsAt =
      input.contractEndsAt === undefined ? found.license.contractEndsAt : new Date(input.contractEndsAt);
    const license = await convertTrialLicense(
      deps,
      tx,
      found.license,
      { planId: input.planId, contractEndsAt },
      actor,
      now,
    );
    const trial = await markTrialConverted(tx, license, "sales", actor, now);
    return trialView(trial ?? found.trial);
  });
}
