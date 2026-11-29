import { licenses } from "@marquekey/db/licenses";
import { defineMessage } from "@marquekey/i18n";
import { eq } from "drizzle-orm";
import { principalActor, recordEvent } from "../audit/audit.service.ts";
import type { Actor, BaseDeps, Principal, Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { assertReauthenticated } from "../sessions/sessions.service.ts";
import type { LicenseRow } from "./licenses.documents.ts";
import { cancelLiveSubscriptionsOfLicense } from "./licenses.stripe-cancel.ts";
import { overridesFor } from "./licenses.terms.ts";
import { currentPrefixes, type LicenseScope, licenseEventBase, licenseView, ownedLicense } from "./licenses.view.ts";

export type Transition = "suspend" | "resume" | "revoke";

const TRANSITIONS: Record<
  Transition,
  {
    from: readonly LicenseRow["status"][];
    to: LicenseRow["status"];
    event: "license.suspended" | "license.resumed" | "license.revoked";
  }
> = {
  suspend: { from: ["active"], to: "suspended", event: "license.suspended" },
  resume: { from: ["suspended"], to: "active", event: "license.resumed" },
  revoke: { from: ["active", "suspended"], to: "revoked", event: "license.revoked" },
};

export async function transitionLicenseIn(
  tx: Tx,
  scope: LicenseScope,
  actor: Actor,
  id: string,
  action: Transition,
  now: Date,
  extra: Record<string, unknown> = {},
) {
  const rule = TRANSITIONS[action];
  const before = await ownedLicense(tx, scope, id, "update");
  if (!rule.from.includes(before.status)) {
    throw new AppError(
      "invalid_transition",
      defineMessage("a {status} license cannot be changed with {action}"),
      { status: before.status, action },
      { status: before.status },
    );
  }
  const [row] = await tx
    .update(licenses)
    .set({
      status: rule.to,
      suspensionReason: rule.to === "suspended" ? "manual" : null,
      revision: before.revision + 1,
      updatedAt: now,
    })
    .where(eq(licenses.id, id))
    .returning();
  const updated = row as LicenseRow;
  await recordEvent(tx, actor, {
    action: rule.event,
    ...licenseEventBase(before, now),
    data: { licenseId: id, from: before.status, to: rule.to, ...extra },
  });
  if (action === "revoke") {
    await cancelLiveSubscriptionsOfLicense(tx, actor, before, now);
  }
  return licenseView(updated, (await currentPrefixes(tx, [id])).get(id) ?? null, await overridesFor(tx, updated));
}

export async function transitionLicense(deps: BaseDeps, principal: Principal, id: string, action: Transition) {
  if (action === "revoke" && principal.session) {
    await assertReauthenticated(deps, principal.session);
  }
  const now = deps.now();
  return deps.db.transaction((tx) => transitionLicenseIn(tx, principal, principalActor(principal), id, action, now));
}
