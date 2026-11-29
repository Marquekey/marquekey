import {
  type ArtifactManifestVerification,
  type ArtifactManifestVerifierOptions,
  type BrandVerification,
  type BrandVerifierOptions,
  type BundleVerification,
  type BundleVerifierOptions,
  verifyArtifactManifestBundleWith,
  verifyBrandBundleWith,
  verifyBundleWith,
} from "./verifier.ts";

export * from "./verify.shared.ts";

export function verifyBundle(bundle: string, options: BundleVerifierOptions): Promise<BundleVerification> {
  return verifyBundleWith(bundle, options, { devRootAllowed: true });
}

export function verifyArtifactManifestBundle(
  bundle: string,
  options: ArtifactManifestVerifierOptions,
): Promise<ArtifactManifestVerification> {
  return verifyArtifactManifestBundleWith(bundle, options, { devRootAllowed: true });
}

export function verifyBrandBundle(bundle: string, options: BrandVerifierOptions): Promise<BrandVerification> {
  return verifyBrandBundleWith(bundle, options, { devRootAllowed: true });
}
