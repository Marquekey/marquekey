import type { SeededLicense } from "@marquekey/db/seed-dev";
import { thumbprint } from "@marquekey/format/sign";
import { generateKeyPair } from "@marquekey/root-signing";
import type { Deps } from "../infra/context.ts";
import { DEV_SEED_MODE, type DevSeed } from "../infra/seeds.registry.ts";
import { issueLicenseDocument, licenseForDocument, renewAfterFractionOf } from "./licenses.documents.ts";

export interface SeededBundle {
  licenseId: string;
  productId: string;
  instanceJkt: string;
  bundle: string;
}

export async function seedTestDocuments(
  deps: Deps,
  vendorId: string,
  seeded: readonly SeededLicense[],
): Promise<SeededBundle[]> {
  const bundles: SeededBundle[] = [];
  for (const { licenseId, productId } of seeded) {
    const instance = await generateKeyPair();
    const jkt = await thumbprint(new Uint8Array(Buffer.from(instance.jwk.pub, "base64url")));
    const issued = await deps.db.transaction(async (tx) => {
      const license = await licenseForDocument(tx, { vendorId, productId, mode: DEV_SEED_MODE, licenseId }, "none");
      return issueLicenseDocument(deps, tx, {
        license,
        activationId: null,
        instanceJkt: jkt,
        channel: "online",
        previousTermsHash: null,
        renewAfterFraction: await renewAfterFractionOf(tx, license),
      });
    });
    bundles.push({ licenseId, productId, instanceJkt: jkt, bundle: issued.bundle });
  }
  return bundles;
}

export const seeds: readonly DevSeed[] = [
  {
    id: "licenses",
    order: 20,
    run: async (deps, seeded) => {
      const bundles = await seedTestDocuments(deps, seeded.vendorId, seeded.licenses);
      return seeded.licenses.flatMap((license) => {
        const signed = bundles.find((bundle) => bundle.licenseId === license.licenseId);
        return [
          `license ${license.licenseId} of ${license.productId}: ${license.licenseKey}`,
          `  bundle for instance ${signed?.instanceJkt ?? ""}: ${signed?.bundle ?? ""}`,
        ];
      });
    },
  },
];
