import { auditChain, auditSettings } from "@marquekey/db/enterprise/audit";
import { defineMessage } from "@marquekey/i18n";
import { count, desc, eq } from "drizzle-orm";
import { recordForPrincipal } from "../../audit/audit.service.ts";
import { retentionOf } from "../../events/events.service.ts";
import type { Deps, Principal } from "../../infra/context.ts";
import { AppError } from "../../infra/errors.ts";
import { readVendorSettings } from "../../infra/settings.ts";
import { assertOwnerProof } from "../../sessions/sessions.service.ts";
import { assertVendorWide } from "./audit.exports.ts";

export async function getAuditSettings(deps: Deps, principal: Principal) {
  assertVendorWide(principal);
  const vendorId = principal.vendorId;
  const [row] = await deps.db.select().from(auditSettings).where(eq(auditSettings.vendorId, vendorId));
  const limits = await readVendorSettings(deps.db, vendorId, [
    "audit.advanced.maxRetentionDays",
    "events.retentionDays",
  ]);
  const retention = await retentionOf(deps, vendorId);
  const [latest] = await deps.db
    .select({ day: auditChain.day })
    .from(auditChain)
    .where(eq(auditChain.vendorId, vendorId))
    .orderBy(desc(auditChain.day))
    .limit(1);
  const [counted] = await deps.db.select({ total: count() }).from(auditChain).where(eq(auditChain.vendorId, vendorId));
  return {
    retentionDays: row?.retentionDays ?? limits["events.retentionDays"],
    hashChainEnabled: row?.hashChainEnabled ?? false,
    communityRetentionDays: limits["events.retentionDays"],
    maxRetentionDays: limits["audit.advanced.maxRetentionDays"],
    effectiveRetentionDays: retention.purgeDays,
    chainLastDay: latest?.day ?? null,
    chainDays: counted?.total ?? 0,
  };
}

export async function updateAuditSettings(
  deps: Deps,
  principal: Principal,
  patch: { retentionDays?: number | undefined; hashChainEnabled?: boolean | undefined },
) {
  assertVendorWide(principal);
  const current = await getAuditSettings(deps, principal);
  if (patch.retentionDays !== undefined && patch.retentionDays > current.maxRetentionDays) {
    throw new AppError(
      "invalid_request",
      defineMessage("retentionDays: at most {max} days"),
      {
        max: current.maxRetentionDays,
      },
      { setting: "retentionDays" },
    );
  }
  const isLowering = patch.retentionDays !== undefined && patch.retentionDays < current.retentionDays;
  const isTurningOff = patch.hashChainEnabled === false && current.hashChainEnabled;
  if (isLowering || isTurningOff) {
    await assertOwnerProof(deps, principal);
  }
  const values = {
    retentionDays: patch.retentionDays ?? current.retentionDays,
    hashChainEnabled: patch.hashChainEnabled ?? current.hashChainEnabled,
    updatedAt: deps.now(),
  };
  const from = { retentionDays: current.retentionDays, hashChainEnabled: current.hashChainEnabled };
  const to = { retentionDays: values.retentionDays, hashChainEnabled: values.hashChainEnabled };
  await deps.db.transaction(async (tx) => {
    await tx
      .insert(auditSettings)
      .values({ vendorId: principal.vendorId, ...values })
      .onConflictDoUpdate({ target: auditSettings.vendorId, set: values });
    await recordForPrincipal(tx, principal, {
      action: "settings.updated",
      vendorId: principal.vendorId,
      at: values.updatedAt,
      data: {
        area: "audit",
        keys: Object.entries(patch).flatMap(([key, value]) => (value === undefined ? [] : [key])),
        from,
        to,
      },
    });
  });
  return getAuditSettings(deps, principal);
}
