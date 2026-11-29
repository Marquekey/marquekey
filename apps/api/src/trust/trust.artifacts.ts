import { type ArtifactManifestInput, formatBundle, signArtifactManifest } from "@marquekey/format/sign";
import { defineMessage } from "@marquekey/i18n";
import { testOrLive } from "@marquekey/platform/modes";
import type { Deps, TenantScope, Tx } from "../infra/context.ts";
import { AppError } from "../infra/errors.ts";
import { latestRevocation } from "./trust.service.ts";
import { type ActiveSigner, activeSigner } from "./trust.sign.ts";

const ARTIFACT_SIGN = "artifact.sign";

export type ManifestLeaf = Omit<ArtifactManifestInput, "iss" | "aud" | "mod">;

export async function manifestSigner(deps: Deps, tx: Tx, scope: TenantScope): Promise<ActiveSigner> {
  const signer = await activeSigner(deps, tx, scope, null);
  if (!signer.ceiling.cap.includes(ARTIFACT_SIGN)) {
    throw new AppError(
      "issuer_capability_missing",
      defineMessage("the issuer certificate of this mode cannot sign release manifests; rotate the issuer"),
    );
  }
  return signer;
}

export async function signManifestBundles(
  tx: Tx,
  signer: ActiveSigner,
  leaves: ReadonlyMap<string, ManifestLeaf>,
): Promise<Record<string, string>> {
  const { scope } = signer;
  const sign = (message: Uint8Array) => signer.key.sign(message);
  const revocation = (await latestRevocation(tx, scope, signer.rootId))?.token;
  const bundles: Record<string, string> = {};
  for (const [variant, leaf] of leaves) {
    const token = await signArtifactManifest(
      { ...leaf, iss: signer.kid, aud: scope.productId, mod: testOrLive(scope.mode) },
      sign,
    );
    bundles[variant] = formatBundle({
      leafTyp: "artifact-manifest+jwt",
      certificate: signer.certificate,
      leaf: token,
      ...(revocation === undefined ? {} : { revocation }),
    });
  }
  return bundles;
}
