import { activateResponseSchema } from "@marquekey/contracts/instance";
import { modeSchema } from "@marquekey/contracts/primitives";
import { trialClaims, trials } from "@marquekey/db/trials";
import { REQUEST_LIFETIMES, TRIAL_CLAIM_TYP } from "@marquekey/format/schemas";
import { parseCompactJws } from "@marquekey/format/sign";
import { verifyTrialClaim } from "@marquekey/format/verify";
import { defineMessage } from "@marquekey/i18n";
import { numericDate } from "@marquekey/platform/time";
import { and, eq, isNull } from "drizzle-orm";
import { refreshActivationDocument } from "../activations/activations.documents.ts";
import {
  activationNotFound,
  assertInstanceChannelOpen,
  assertServedHost,
  claimRequest,
  instanceActor,
  liveActivationOf,
  serverTimeOf,
} from "../activations/activations.service.ts";
import { recordEvent } from "../audit/audit.service.ts";
import { rateLimitAddress } from "../infra/client-ip.ts";
import type { Deps, InstanceCaller } from "../infra/context.ts";
import { withVendor } from "../infra/db.ts";
import { AppError } from "../infra/errors.ts";
import { vendorOfProduct } from "../infra/products.ts";
import { enforceRateLimit, perMinute } from "../infra/rate-limit.ts";
import { isSigningPaused } from "../instance-backups/instance-backups.restore.ts";
import { assertLicenseServes, licenseForDocument } from "../licenses/licenses.documents.ts";
import { licenseEventBase } from "../licenses/licenses.view.ts";
import { nonceHashOf } from "./trials.service.ts";

function trialPending() {
  return new AppError("trial_pending", defineMessage("the trial is not ready yet"));
}

function claimOf(token: string): { nonce: string; product: string } {
  try {
    const { payload } = parseCompactJws(token, TRIAL_CLAIM_TYP);
    return {
      nonce: typeof payload.nonce === "string" ? payload.nonce : "",
      product: typeof payload.aud === "string" ? payload.aud : "",
    };
  } catch {
    throw new AppError("invalid_request", defineMessage("the trial claim is not valid"));
  }
}

async function claimedTrial(base: Deps, token: string) {
  const claim = claimOf(token);
  const vendorId = await vendorOfProduct(base.db, claim.product);
  if (vendorId === null) {
    throw trialPending();
  }
  const deps = await withVendor(base, vendorId);
  const nonceHash = nonceHashOf(claim.nonce);
  const [found] = await deps.db
    .select({ trial: trials })
    .from(trialClaims)
    .innerJoin(
      trials,
      and(
        eq(trials.vendorId, trialClaims.vendorId),
        eq(trials.productId, trialClaims.productId),
        eq(trials.mode, trialClaims.mode),
        eq(trials.id, trialClaims.trialId),
      ),
    )
    .where(eq(trialClaims.nonceHash, nonceHash));
  const verified =
    found &&
    (await verifyTrialClaim(token, { product: found.trial.productId, now: numericDate(deps.now()) }).catch(() => null));
  if (!found || !verified || verified.jkt !== found.trial.instanceJkt) {
    throw trialPending();
  }
  return { deps, trial: found.trial, nonceHash, verified };
}

export async function claimInstanceTrial(base: Deps, input: { claim: string; host: string; ip: string }) {
  const now = base.now();
  const window = await perMinute(base.db, "rateLimit.activatePerIpPerMinute");
  await enforceRateLimit(base.db, `instance:trial-claim:${rateLimitAddress(input.ip)}`, window, now);
  const { deps, trial, nonceHash, verified } = await claimedTrial(base, input.claim);
  const { jkt } = verified;
  const caller: InstanceCaller = {
    vendorId: trial.vendorId,
    productId: trial.productId,
    mode: modeSchema.parse(trial.mode),
    instanceJkt: jkt,
    activationId: null,
    licenseId: trial.licenseId,
  };
  if (await isSigningPaused(deps.db)) {
    throw new AppError("issuer_unavailable", defineMessage("signing is paused until the restored chain is reviewed"));
  }
  const claimed = await deps.db
    .transaction(async (tx) => {
      await assertInstanceChannelOpen(tx, trial.vendorId, now, "activate");
      const license = await licenseForDocument(tx, { ...trial, licenseId: trial.licenseId }, "none");
      await assertServedHost({ db: tx, now: deps.now, config: deps.config }, input.host, license);
      assertLicenseServes(license, now);
      const activation = await liveActivationOf(tx, license, jkt);
      if (!activation) {
        throw activationNotFound();
      }
      if (!(await claimRequest(tx, verified, REQUEST_LIFETIMES.networkSeconds))) {
        throw new AppError("replayed_request", defineMessage("this trial claim was already received"));
      }
      const document = await refreshActivationDocument(deps, tx, activation, {
        channel: "online",
        req: verified.fingerprint,
      });
      if (document.bundle === null) {
        throw activationNotFound();
      }
      const [first] = await tx
        .update(trialClaims)
        .set({ claimedAt: now })
        .where(and(eq(trialClaims.nonceHash, nonceHash), isNull(trialClaims.claimedAt)))
        .returning({ nonceHash: trialClaims.nonceHash });
      if (first) {
        await recordEvent(tx, instanceActor({ instanceJkt: jkt }), {
          action: "trial.claimed",
          ...licenseEventBase(license, now),
          data: { trialId: trial.id, activationId: activation.id },
        });
      }
      return { activation, bundle: document.bundle, renewAfter: document.renewAfter ?? now };
    })
    .catch((error: unknown) => {
      throw error instanceof AppError ? error.withCaller(caller) : error;
    });
  return {
    caller: { ...caller, activationId: claimed.activation.id },
    body: activateResponseSchema.parse({
      activationId: claimed.activation.id,
      bundle: claimed.bundle,
      renewAfter: claimed.renewAfter.toISOString(),
      ...serverTimeOf(now),
    }),
  };
}
