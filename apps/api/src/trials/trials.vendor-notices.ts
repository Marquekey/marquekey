import type { Tx } from "@marquekey/db";
import { customerName } from "../customers/customers.service.ts";
import type { LicenseRow } from "../licenses/licenses.documents.ts";
import { emitNotice, modeOf } from "../notifications/notifications.service.ts";
import { productForDocument } from "../products/products.service.ts";

type Scope = Pick<LicenseRow, "vendorId" | "resellerId" | "productId" | "mode" | "id" | "customerId">;

async function base(tx: Tx, license: Scope, trial: { id: string; endsAt: Date }) {
  const [product, name] = await Promise.all([
    productForDocument(tx, license.vendorId, license.productId),
    customerName(tx, { vendorId: license.vendorId, mode: license.mode, customerId: license.customerId }),
  ]);
  return {
    vendorId: license.vendorId,
    resellerId: license.resellerId,
    mode: modeOf(license.mode),
    subject: { type: "license", ref: license.id, name: name ?? license.customerId },
    data: {
      trialId: trial.id,
      licenseId: license.id,
      productName: product?.name ?? "",
      endsAt: trial.endsAt.toISOString(),
    },
  };
}

export async function noticeTrialConverted(
  tx: Tx,
  license: Scope,
  trial: { id: string; endsAt: Date },
  to: "store" | "sales",
  at: Date,
) {
  const shared = await base(tx, license, trial);
  await emitNotice(tx, {
    type: "trial.converted",
    ...shared,
    data: { ...shared.data, to },
    dedupeKey: `trial.converted:${trial.id}`,
    at,
  });
}

export async function noticeTrialEnding(
  tx: Tx,
  license: Scope,
  trial: { id: string; endsAt: Date },
  daysLeft: number,
  at: Date,
) {
  const shared = await base(tx, license, trial);
  await emitNotice(tx, {
    type: "trial.ending",
    ...shared,
    data: { ...shared.data, daysLeft },
    dedupeKey: `trial.ending:${trial.id}:${trial.endsAt.toISOString()}`,
    at,
  });
}

export async function noticeTrialExpired(tx: Tx, license: Scope, trial: { id: string; endsAt: Date }, at: Date) {
  const shared = await base(tx, license, trial);
  await emitNotice(tx, {
    type: "trial.expired",
    ...shared,
    dedupeKey: `trial.expired:${trial.id}:${trial.endsAt.toISOString()}`,
    at,
  });
}
