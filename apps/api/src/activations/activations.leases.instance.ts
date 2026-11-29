import { leaseReleaseResponseSchema, leaseResponseSchema } from "@marquekey/contracts/instance";
import { activations } from "@marquekey/db/activations";
import { defineMessage } from "@marquekey/i18n";
import { and, eq } from "drizzle-orm";
import {
  isFloatingPlan,
  leaseEventBase,
  leaseNotFound,
  liveLeaseOf,
  releaseLease,
} from "../enterprise/floating-pool/floating-pool.service.ts";
import type { Deps, SignedInstance, Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { enforceRateLimit, perMinute } from "../infra/rate-limit.ts";
import { isSigningPaused } from "../instance-backups/instance-backups.restore.ts";
import { assertLicenseServes, type LicenseRow, licenseForDocument } from "../licenses/licenses.documents.ts";
import type { ActivationRow } from "./activations.documents.ts";
import { holdLease, type LeaseOperation } from "./activations.leases.ts";
import {
  activationNotFound,
  assertInstanceChannelOpen,
  instanceActor,
  instanceRateKey,
  serverTimeOf,
} from "./activations.service.ts";

interface Seat {
  activation: ActivationRow;
  license: LicenseRow;
}

async function seatOf(tx: Tx, signed: SignedInstance): Promise<Seat> {
  const license = await licenseForDocument(tx, signed, "update");
  const [activation] = await tx
    .select()
    .from(activations)
    .where(and(eq(activations.vendorId, signed.vendorId), eq(activations.id, signed.activationId)));
  if (!activation || activation.status === "deactivated") {
    throw activationNotFound();
  }
  if (signed.epoch !== activation.epoch) {
    throw new AppError("epoch_conflict", defineMessage("this instance is active with another epoch"));
  }
  if (!(await isFloatingPlan(tx, license, "share"))) {
    throw leaseNotFound();
  }
  return { activation, license };
}

async function assertOpen(deps: Deps, signed: SignedInstance, operation: LeaseOperation | "release") {
  const now = deps.now();
  const window = await perMinute(deps.db, "rateLimit.refreshPerActivationPerMinute");
  await enforceRateLimit(deps.db, await instanceRateKey(deps, signed, `lease:${operation}`), window, now);
  await assertInstanceChannelOpen(deps.db, signed.vendorId, now, "refresh");
}

async function leased(deps: Deps, signed: SignedInstance, operation: LeaseOperation, seconds?: number) {
  await assertOpen(deps, signed, operation);
  if (await isSigningPaused(deps.db)) {
    throw new AppError("issuer_unavailable", defineMessage("signing is paused until the restored chain is reviewed"));
  }
  const now = deps.now();
  const { lease, issued } = await deps.db.transaction(async (tx) => {
    const seat = await seatOf(tx, signed);
    assertLicenseServes(seat.license, now);
    return holdLease(deps, tx, { ...seat, operation, seconds, req: signed.fingerprint });
  });
  return leaseResponseSchema.parse({
    leaseId: lease.id,
    bundle: issued.bundle,
    expiresAt: lease.expiresAt.toISOString(),
    renewAfter: issued.renewAfter.toISOString(),
    ...serverTimeOf(now),
  });
}

export function checkoutLease(deps: Deps, signed: SignedInstance) {
  return leased(deps, signed, "checkout");
}

export function renewLease(deps: Deps, signed: SignedInstance) {
  return leased(deps, signed, "renew");
}

export function borrowLease(deps: Deps, signed: SignedInstance, seconds: number | undefined) {
  return leased(deps, signed, "borrow", seconds);
}

export async function releaseInstanceLease(deps: Deps, signed: SignedInstance) {
  await assertOpen(deps, signed, "release");
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const { activation, license } = await seatOf(tx, signed);
    const lease = await liveLeaseOf(tx, activation, now);
    const released =
      lease &&
      (await releaseLease(tx, instanceActor(activation), lease, {
        base: leaseEventBase(license, now),
        via: "instance",
      }));
    if (!released) {
      throw leaseNotFound();
    }
    return leaseReleaseResponseSchema.parse({ leaseId: released.id, releasedAt: now.toISOString() });
  });
}
