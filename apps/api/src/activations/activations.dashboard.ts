import type { ActivationStatus } from "@marquekey/contracts/enums";
import { activations } from "@marquekey/db/activations";
import { licenses } from "@marquekey/db/licenses";
import { defineMessage } from "@marquekey/i18n";
import { and, eq } from "drizzle-orm";
import { hasEvent, principalActor, recordEvent } from "../audit/audit.service.ts";
import type { Deps, Principal, Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { afterPosition, type Keyset, orderOf, type PageRequest, pageWindow, toPage } from "../infra/pagination.ts";
import { licenseForDocument } from "../licenses/licenses.documents.ts";
import { licenseEventBase, visibleLicenses } from "../licenses/licenses.view.ts";
import { activationView, deactivateActivation, ownedActivation, takeOverActivation } from "./activations.service.ts";

const ACTIVATIONS_ORDER: Keyset = { sort: activations.firstSeenAt, id: activations.id, direction: "desc" };

export interface ActivationQuery extends PageRequest {
  licenseId?: string | undefined;
  productId?: string | undefined;
  status?: ActivationStatus | undefined;
}

export async function listActivations(deps: Pick<Deps, "db">, principal: Principal, request: ActivationQuery) {
  const window = await pageWindow(deps.db, request, "act_");
  const rows = await deps.db
    .select({ row: activations })
    .from(activations)
    .innerJoin(
      licenses,
      and(
        eq(licenses.vendorId, activations.vendorId),
        eq(licenses.productId, activations.productId),
        eq(licenses.mode, activations.mode),
        eq(licenses.id, activations.licenseId),
      ),
    )
    .where(
      and(
        visibleLicenses(principal, "read"),
        request.licenseId ? eq(activations.licenseId, request.licenseId) : undefined,
        request.productId ? eq(activations.productId, request.productId) : undefined,
        request.status ? eq(activations.status, request.status) : undefined,
        afterPosition(window, ACTIVATIONS_ORDER),
      ),
    )
    .orderBy(...orderOf(ACTIVATIONS_ORDER))
    .limit(window.limit + 1);
  return toPage(
    rows.map(({ row }) => row),
    window,
    (row) => ({ key: row.firstSeenAt, id: row.id }),
    activationView,
  );
}

async function lockedActivation(tx: Tx, principal: Principal, id: string) {
  const found = await ownedActivation(tx, principal, id);
  const license = await licenseForDocument(tx, found, "update");
  return { row: await ownedActivation(tx, principal, id), license };
}

export async function deactivateLostActivation(deps: Pick<Deps, "db" | "now">, principal: Principal, id: string) {
  return deps.db.transaction(async (tx) => {
    const { row } = await lockedActivation(tx, principal, id);
    const updated = await deactivateActivation(tx, row, {
      actor: principalActor(principal),
      via: "lost",
      at: deps.now(),
    });
    return activationView(updated ?? row);
  });
}

export async function releaseActivationSlot(deps: Pick<Deps, "db" | "now">, principal: Principal, id: string) {
  const now = deps.now();
  return deps.db.transaction(async (tx) => {
    const { row, license } = await lockedActivation(tx, principal, id);
    const holdsPlace =
      row.status === "deactivated" && row.slotReleasedAt === null && (row.documentExpiresAt ?? now) > now;
    if (!holdsPlace) {
      throw new AppError(
        "activation_not_holding_place",
        defineMessage("only a deactivated activation with a current document holds a place"),
      );
    }
    const [updated] = await tx
      .update(activations)
      .set({ slotReleasedAt: now })
      .where(and(eq(activations.vendorId, row.vendorId), eq(activations.id, row.id)))
      .returning();
    await recordEvent(tx, principalActor(principal), {
      action: "activation.slot_released",
      ...licenseEventBase(license, now),
      data: { activationId: row.id, licenseId: row.licenseId },
    });
    return activationView(updated ?? row);
  });
}

export async function acceptActivationEpoch(deps: Deps, principal: Principal, id: string, epoch: number) {
  return deps.db.transaction(async (tx) => {
    const { row, license } = await lockedActivation(tx, principal, id);
    const conflict = await hasEvent(tx, {
      vendorId: row.vendorId,
      action: "activation.epoch_conflict",
      data: { activationId: row.id, epoch },
    });
    if (row.status !== "active" || epoch <= row.epoch || !conflict) {
      throw new AppError(
        "epoch_conflict",
        defineMessage("no copy of this activation reported epoch {epoch}; only a reported, greater epoch is accepted"),
        { epoch },
      );
    }
    const taken = await takeOverActivation(deps, tx, {
      previous: row,
      license,
      epoch,
      actor: principalActor(principal),
      by: "dashboard",
    });
    return activationView(taken);
  });
}
