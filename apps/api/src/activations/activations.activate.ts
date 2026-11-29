import { activateResponseSchema } from "@marquekey/contracts/instance";
import { modeSchema } from "@marquekey/contracts/primitives";
import type { Db } from "@marquekey/db";
import { activations } from "@marquekey/db/activations";
import { ACTIVATION_REQUEST_TYP, REQUEST_LIFETIMES } from "@marquekey/format/schemas";
import { parseCompactJws } from "@marquekey/format/sign";
import { type ActivationRequestClaims, verifyActivationRequest } from "@marquekey/format/verify";
import { defineMessage } from "@marquekey/i18n";
import { testOrLive } from "@marquekey/platform/modes";
import { hashLicenseKeyLkh } from "@marquekey/platform/secrets";
import { SETTINGS } from "@marquekey/platform/settings";
import { fromNumericDate, numericDate } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { planQuotaOf } from "../cloud-plans/cloud-plans.service.ts";
import { isFloatingPlan } from "../enterprise/floating-pool/floating-pool.service.ts";
import { rateLimitAddress } from "../infra/client-ip.ts";
import type { Deps, InstanceCaller, Tx } from "../infra/context.ts";
import { withVendor } from "../infra/db.ts";
import { AppError } from "../infra/errors.ts";
import { enforceRateLimit, perMinute, type RateSlot, releaseRate, reserveRate } from "../infra/rate-limit.ts";
import { instanceSetting } from "../infra/settings.ts";
import { isSigningPaused } from "../instance-backups/instance-backups.restore.ts";
import { assertLicenseServes, type LicenseRow, licenseForDocument } from "../licenses/licenses.documents.ts";
import { isCurrentKey, licenseOfCurrentKey, vendorOfCurrentKey } from "../licenses/licenses.keys.ts";
import { assertProductAccepts } from "../products/products.service.ts";
import { type ActivationRow, issueActivationDocument } from "./activations.documents.ts";
import { holdLease } from "./activations.leases.ts";
import {
  acceptedAt,
  assertInstanceChannelOpen,
  assertServedHost,
  assertTrialInstance,
  claimRequest,
  instanceActor,
  laterOf,
  rejectedRequest,
  reportingOf,
  reportOf,
  serverTimeOf,
  storedIp,
  upsertActivation,
} from "./activations.service.ts";

export interface ActivateInput {
  request: string;
  host: string;
  ip: string;
}

export interface VerifiedActivation {
  claims: ActivationRequestClaims;
  jkt: string;
  fingerprint: string;
}

export interface ActivationCredential {
  assertHeld: (tx: Tx, license: LicenseRow) => Promise<void>;
  onActivated?: (tx: Tx, license: LicenseRow, activation: ActivationRow) => Promise<void>;
}

type Outcome =
  | { kind: "activated"; isCreated: boolean; activation: ActivationRow; bundle: string; renewAfter: Date }
  | { kind: "conflict" };

function invalidLicenseKey() {
  return new AppError("invalid_license_key", defineMessage("the license key is not valid"));
}

export async function verifiedActivationRequest(token: string, now: Date): Promise<VerifiedActivation> {
  try {
    const { payload } = parseCompactJws(token, ACTIVATION_REQUEST_TYP);
    const product = typeof payload.aud === "string" ? payload.aud : "";
    const mode = payload.mod === "live" ? "live" : "test";
    return await verifyActivationRequest(token, { product, mode, channel: "network", now: numericDate(now) });
  } catch (error) {
    throw rejectedRequest(error, now);
  }
}

async function activateLocked(
  deps: Deps,
  tx: Tx,
  input: {
    verified: VerifiedActivation;
    license: LicenseRow;
    credential: ActivationCredential;
    ip: string;
  },
): Promise<Outcome> {
  const now = deps.now();
  const { verified } = input;
  const { claims, jkt } = verified;
  const license = await licenseForDocument(tx, { ...input.license, licenseId: input.license.id }, "update");
  await input.credential.assertHeld(tx, license);
  assertLicenseServes(license, now);
  await assertTrialInstance(tx, license, jkt);
  if (!(await claimRequest(tx, verified, REQUEST_LIFETIMES.fileSeconds))) {
    throw new AppError("replayed_request", defineMessage("this activation request was already received"));
  }
  const signedAt = acceptedAt(fromNumericDate(claims.iat), now);
  const seen = {
    ...reportOf(claims, await reportingOf(tx, license.vendorId, license.productId)),
    isOffline: false,
    lastSeenAt: now,
    lastIpTruncated: await storedIp(tx, license.vendorId, input.ip),
  };
  const upserted = await upsertActivation(deps, tx, license, {
    jkt,
    claims,
    actor: instanceActor({ instanceJkt: jkt }),
    by: "instance",
    valuesFor: async (previous) => ({ ...seen, lastSignatureAt: laterOf(previous?.lastSignatureAt ?? null, signedAt) }),
  });
  if (upserted.kind === "conflict") {
    return upserted;
  }
  const { activation } = upserted;
  const issued = (await isFloatingPlan(tx, license, "share"))
    ? (await holdLease(deps, tx, { activation, license, operation: "checkout", req: verified.fingerprint })).issued
    : await issueActivationDocument(deps, tx, activation, license, { req: verified.fingerprint });
  await input.credential.onActivated?.(tx, license, upserted.activation);
  return { kind: "activated", isCreated: upserted.previous === null, activation: upserted.activation, ...issued };
}

async function isKnownInstance(db: Db, license: LicenseRow, instanceJkt: string): Promise<boolean> {
  const [known] = await db
    .select({ id: activations.id })
    .from(activations)
    .where(
      and(
        eq(activations.vendorId, license.vendorId),
        eq(activations.licenseId, license.id),
        eq(activations.instanceJkt, instanceJkt),
      ),
    )
    .limit(1);
  return known !== undefined;
}

async function reservedQuota(deps: Deps, license: LicenseRow, perProduct: number): Promise<RateSlot[]> {
  const perLicense = await instanceSetting(deps.db, "cloud.activations.newPerLicensePerMinute");
  const now = deps.now();
  const licenseSlot = await reserveRate(
    deps.db,
    `instance:license:${license.id}`,
    { max: perLicense, seconds: 60 },
    now,
  );
  const productKey = `instance:product:${license.productId}:${license.mode}`;
  const productSlot = await reserveRate(deps.db, productKey, { max: perProduct, seconds: 60 }, now).catch(
    async (error: unknown) => {
      await releaseRate(deps.db, licenseSlot);
      throw error;
    },
  );
  return [licenseSlot, productSlot];
}

async function releaseQuota(deps: Deps, slots: readonly RateSlot[]) {
  for (const slot of slots) {
    await releaseRate(deps.db, slot).catch((error: unknown) =>
      deps.log("activations.quotaReleaseFailed", { key: slot.key, error: String(error) }),
    );
  }
}

interface Gate {
  active: number;
  waiting: (() => void)[];
}

const gates = new Map<string, Gate>();
const processGate = { capacity: SETTINGS["activations.inFlightPerProcess"].default as number };

async function withGate<T>(key: string, capacity: number, run: () => Promise<T>): Promise<T> {
  const gate = gates.get(key) ?? { active: 0, waiting: [] };
  gates.set(key, gate);
  if (gate.active < capacity) {
    gate.active += 1;
  } else {
    await new Promise<void>((resolve) => gate.waiting.push(resolve));
  }
  try {
    return await run();
  } finally {
    const next = gate.waiting.shift();
    if (next) {
      next();
    } else {
      gate.active -= 1;
      if (gate.active === 0) {
        gates.delete(key);
      }
    }
  }
}

async function activateFor(
  deps: Deps,
  input: ActivateInput,
  verified: VerifiedActivation,
  license: LicenseRow,
  credential: ActivationCredential,
) {
  const now = deps.now();
  if (license.productId !== verified.claims.aud) {
    throw new AppError("unknown_product", defineMessage("the license key is of another product"));
  }
  if (testOrLive(license.mode) !== verified.claims.mod) {
    throw new AppError("mode_mismatch", defineMessage("the license key is of {mode} mode"), { mode: license.mode });
  }
  const slots = await withGate("process", processGate.capacity, async () => {
    processGate.capacity = await instanceSetting(deps.db, "activations.inFlightPerProcess");
    await assertServedHost(deps, input.host, license);
    await assertInstanceChannelOpen(deps.db, license.vendorId, now, "activate");
    await assertProductAccepts(deps.db, license);
    assertLicenseServes(license, now);
    if (await isSigningPaused(deps.db)) {
      throw new AppError("issuer_unavailable", defineMessage("signing is paused until the restored chain is reviewed"));
    }
    const perProduct = await planQuotaOf(deps.db, license.vendorId, "quotas.instanceRequestsPerMinutePerProduct", now);
    return perProduct === null || (await isKnownInstance(deps.db, license, verified.jkt))
      ? []
      : await reservedQuota(deps, license, perProduct);
  });
  const outcome = await withGate(`license:${license.id}`, 1, () =>
    withGate("process", processGate.capacity, () =>
      deps.db.transaction((tx) => activateLocked(deps, tx, { verified, license, credential, ip: input.ip })),
    ),
  ).catch(async (error: unknown) => {
    await releaseQuota(deps, slots);
    throw error;
  });
  if (outcome.kind === "conflict" || !outcome.isCreated) {
    await releaseQuota(deps, slots);
  }
  if (outcome.kind === "conflict") {
    throw new AppError(
      "epoch_conflict",
      defineMessage("this instance is active with another epoch; confirm the takeover with a greater epoch"),
    );
  }
  return outcome;
}

export async function activateLicense(
  deps: Deps,
  input: ActivateInput,
  verified: VerifiedActivation,
  license: LicenseRow,
  credential: ActivationCredential,
) {
  const now = deps.now();
  const caller: InstanceCaller = {
    vendorId: license.vendorId,
    productId: license.productId,
    mode: modeSchema.parse(license.mode),
    instanceJkt: verified.jkt,
    activationId: null,
    licenseId: license.id,
  };
  const outcome = await activateFor(deps, input, verified, license, credential).catch((error: unknown) => {
    throw error instanceof AppError ? error.withCaller(caller) : error;
  });
  return {
    caller: { ...caller, activationId: outcome.activation.id },
    isCreated: outcome.isCreated,
    body: activateResponseSchema.parse({
      activationId: outcome.activation.id,
      bundle: outcome.bundle,
      renewAfter: outcome.renewAfter.toISOString(),
      ...serverTimeOf(now),
    }),
  };
}

export async function activateInstance(deps: Deps, input: ActivateInput) {
  const now = deps.now();
  const { scoped, verified, license, keyHash } = await withGate("process", processGate.capacity, async () => {
    const window = await perMinute(deps.db, "rateLimit.activatePerIpPerMinute");
    await enforceRateLimit(deps.db, `instance:activate:${rateLimitAddress(input.ip)}`, window, now);
    const verified = await verifiedActivationRequest(input.request, now);
    const keyHash = verified.claims.lkh === undefined ? null : hashLicenseKeyLkh(verified.claims.lkh);
    const vendorId = keyHash === null ? null : await vendorOfCurrentKey(deps.db, keyHash);
    if (vendorId === null || keyHash === null) {
      throw invalidLicenseKey();
    }
    const scoped = await withVendor(deps, vendorId);
    const license = await licenseOfCurrentKey(scoped.db, keyHash);
    if (!license) {
      throw invalidLicenseKey();
    }
    return { scoped, verified, license, keyHash };
  });
  return activateLicense(scoped, input, verified, license, {
    assertHeld: async (tx, held) => {
      if (!(await isCurrentKey(tx, held, keyHash))) {
        throw invalidLicenseKey();
      }
    },
  });
}
