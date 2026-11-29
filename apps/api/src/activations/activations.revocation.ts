import { activations } from "@marquekey/db/activations";
import { and, eq, ne } from "drizzle-orm";
import { principalActor, recordForPrincipal } from "../audit/audit.service.ts";
import { releaseLicenseLeases } from "../enterprise/floating-pool/floating-pool.service.ts";
import type { Deps, Principal, Tx } from "../infra/context.ts";
import type { LicenseRow } from "../licenses/licenses.documents.ts";
import { transitionLicense } from "../licenses/licenses.transitions.ts";
import { licenseEventBase, type licenseView, ownedLicense } from "../licenses/licenses.view.ts";

async function deactivateAllOfLicense(tx: Tx, principal: Principal, license: LicenseRow, at: Date): Promise<number> {
  const rows = await tx
    .update(activations)
    .set({ status: "deactivated", deactivatedAt: at })
    .where(
      and(
        eq(activations.vendorId, license.vendorId),
        eq(activations.productId, license.productId),
        eq(activations.mode, license.mode),
        eq(activations.licenseId, license.id),
        ne(activations.status, "deactivated"),
      ),
    )
    .returning({ id: activations.id });
  for (const { id } of rows) {
    await recordForPrincipal(tx, principal, {
      action: "activation.deactivated",
      ...licenseEventBase(license, at),
      data: { activationId: id, licenseId: license.id, via: "license_revoked" },
    });
  }
  await releaseLicenseLeases(tx, principalActor(principal), license, at, "license_revoked");
  return rows.length;
}

export async function revokeLicense(
  deps: Deps,
  principal: Principal,
  id: string,
): Promise<ReturnType<typeof licenseView>> {
  return deps.db.transaction(async (tx) => {
    const view = await transitionLicense({ ...deps, db: tx }, principal, id, "revoke");
    await deactivateAllOfLicense(tx, principal, await ownedLicense(tx, principal, id), deps.now());
    return view;
  });
}
