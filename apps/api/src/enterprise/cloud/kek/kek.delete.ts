import type { Tx } from "@marquekey/db";
import { vendorKek, vendors } from "@marquekey/db/vendors";
import { eq } from "drizzle-orm";
import type { SecretBox } from "../../../infra/crypto.ts";

export async function deleteVendorDataKeys(tx: Tx, secrets: SecretBox, vendorId: string): Promise<number> {
  const [vendor] = await tx
    .select({ status: vendors.status })
    .from(vendors)
    .where(eq(vendors.id, vendorId))
    .for("update");
  if (vendor?.status !== "deleting" && vendor?.status !== "deleted") {
    throw new Error("only a vendor being deleted loses its data keys");
  }
  const deleted = await tx
    .delete(vendorKek)
    .where(eq(vendorKek.vendorId, vendorId))
    .returning({ version: vendorKek.version });
  secrets.forget({ vendorId });
  return deleted.length;
}
