import { activations } from "@marquekey/db/activations";
import { floatingLeases } from "@marquekey/db/enterprise/floating";
import { defineMessage } from "@marquekey/i18n";
import { newId } from "@marquekey/platform/ids";
import { addSeconds } from "@marquekey/platform/time";
import { and, eq } from "drizzle-orm";
import { recordEvent } from "../audit/audit.service.ts";
import { licenseMailContext } from "../emails/emails.customer.ts";
import {
  type LeaseRow,
  leaseEventBase,
  leaseNotFound,
  liveLeaseCount,
  liveLeaseOf,
} from "../enterprise/floating-pool/floating-pool.service.ts";
import { KmsUnavailable, recordKmsFailure } from "../enterprise/kms/kms.signer.ts";
import type { Deps, Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { vendorSetting } from "../infra/settings.ts";
import {
  assertLicenseServes,
  type IssuedDocument,
  type LicenseRow,
  licenseForDocument,
  servesLicense,
} from "../licenses/licenses.documents.ts";
import { type ActivationRow, issueActivationDocument } from "./activations.documents.ts";
import { instanceActor, placeRules } from "./activations.service.ts";

export type LeaseOperation = "checkout" | "renew" | "borrow";

export interface LeaseInput {
  activation: ActivationRow;
  license: LicenseRow;
  operation: LeaseOperation;
  seconds?: number | undefined;
  channel?: "online" | "offline";
  req?: string;
}

interface PoolRoom {
  max: number;
  live: number;
}

async function poolRoom(tx: Tx, license: LicenseRow, at: Date): Promise<PoolRoom> {
  const { maxActivations: max } = await placeRules(tx, license);
  return { max, live: await liveLeaseCount(tx, license, at) };
}

async function recordDenied(
  tx: Tx,
  input: { activation: ActivationRow; license: LicenseRow; room: PoolRoom; at: Date },
) {
  const { activation, license, room } = input;
  await recordEvent(tx, instanceActor(activation), {
    action: "lease.denied",
    ...leaseEventBase(license, input.at),
    data: { licenseId: license.id, instanceJkt: activation.instanceJkt, max: room.max, live: room.live },
  });
}

async function poolExhausted(deps: Deps, tx: Tx, input: LeaseInput, room: PoolRoom) {
  const { activation, license } = input;
  const at = deps.now();
  const context = await licenseMailContext(tx, deps, license);
  const links = {
    portalUrl: context?.portalUrl || null,
    upgradeUrl: context?.switches.canBuy ? context.storeUrl : null,
  };
  return new AppError(
    "pool_exhausted",
    defineMessage("the license allows {max} concurrent instances and all of them are in use"),
    { max: room.max },
    links,
  ).withAfterRollback((scoped) =>
    scoped.db.transaction((rollback) => recordDenied(rollback, { activation, license, room, at })),
  );
}

async function leaseSecondsOf(tx: Tx, input: LeaseInput): Promise<number> {
  const { vendorId } = input.license;
  if (input.operation !== "borrow") {
    return vendorSetting(tx, vendorId, "floating.leaseSeconds");
  }
  const max = await vendorSetting(tx, vendorId, "floating.borrowMaxSeconds");
  if (input.seconds === undefined) {
    throw new AppError("invalid_request", defineMessage("a borrow needs its seconds"));
  }
  if (input.seconds > max) {
    throw new AppError("borrow_too_long", defineMessage("a borrow lasts at most {max} seconds"), { max }, { max });
  }
  return input.seconds;
}

async function storeLease(
  tx: Tx,
  input: { current: LeaseRow | null; activation: ActivationRow; license: LicenseRow; issued: IssuedDocument },
  values: { kind: LeaseRow["kind"]; at: Date },
): Promise<LeaseRow> {
  const { current, activation, license, issued } = input;
  if (current) {
    const [renewed] = await tx
      .update(floatingLeases)
      .set({ kind: values.kind, expiresAt: issued.expiresAt, jti: issued.jti })
      .where(and(eq(floatingLeases.vendorId, current.vendorId), eq(floatingLeases.id, current.id)))
      .returning();
    return renewed ?? current;
  }
  const [created] = await tx
    .insert(floatingLeases)
    .values({
      id: newId("lea_", values.at),
      vendorId: license.vendorId,
      productId: license.productId,
      mode: license.mode,
      licenseId: license.id,
      activationId: activation.id,
      kind: values.kind,
      jti: issued.jti,
      grantedAt: values.at,
      expiresAt: issued.expiresAt,
    })
    .returning();
  if (!created) {
    throw leaseNotFound();
  }
  await recordEvent(tx, instanceActor(activation), {
    action: "lease.granted",
    ...leaseEventBase(license, values.at),
    data: {
      leaseId: created.id,
      licenseId: license.id,
      activationId: activation.id,
      kind: created.kind,
      expiresAt: created.expiresAt.toISOString(),
    },
  });
  return created;
}

export async function holdLease(deps: Deps, tx: Tx, input: LeaseInput) {
  const now = deps.now();
  const { activation, license, operation } = input;
  assertLicenseServes(license, now);
  const current = await liveLeaseOf(tx, activation, now);
  if (operation === "renew" && !current) {
    throw leaseNotFound();
  }
  const room = await poolRoom(tx, license, now);
  if (current ? room.live > room.max : room.live >= room.max) {
    throw await poolExhausted(deps, tx, input, room);
  }
  const wanted = addSeconds(now, await leaseSecondsOf(tx, input));
  const issued = await issueActivationDocument(deps, tx, activation, license, {
    notAfter: current && current.expiresAt > wanted ? current.expiresAt : wanted,
    ...(input.channel === undefined ? {} : { channel: input.channel }),
    ...(input.req === undefined ? {} : { req: input.req }),
  });
  const kind = current?.kind === "borrow" || operation === "borrow" ? "borrow" : "lease";
  const lease = await storeLease(tx, { current, activation, license, issued }, { kind, at: now });
  return { lease, issued };
}

export type PoolEntry =
  | { kind: "entered"; issued: IssuedDocument }
  | { kind: "full" }
  | { kind: "kms_unavailable" }
  | { kind: "stale"; activation: ActivationRow; license: LicenseRow };

export async function enterPool(
  deps: Deps,
  tx: Tx,
  input: { activation: ActivationRow; req: string },
): Promise<PoolEntry> {
  const { req } = input;
  const license = await licenseForDocument(tx, input.activation, "update");
  const [activation] = await tx
    .select()
    .from(activations)
    .where(and(eq(activations.vendorId, input.activation.vendorId), eq(activations.id, input.activation.id)))
    .for("update");
  const now = deps.now();
  if (activation?.status !== "active" || !servesLicense(license, now)) {
    return { kind: "stale", activation: activation ?? input.activation, license };
  }
  const room = await poolRoom(tx, license, now);
  if (room.live >= room.max) {
    await recordDenied(tx, { activation, license, room, at: now });
    return { kind: "full" };
  }
  try {
    const { issued } = await tx.transaction((savepoint) =>
      holdLease(deps, savepoint, { activation, license, operation: "checkout", req }),
    );
    return { kind: "entered", issued };
  } catch (error) {
    if (!(error instanceof KmsUnavailable)) {
      throw error;
    }
    await recordKmsFailure(deps, tx, error.key, error.failure);
    return { kind: "kms_unavailable" };
  }
}
