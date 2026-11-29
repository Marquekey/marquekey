import { SIGNER_ISSUER, signerIdentity } from "@marquekey/contracts/release-manifest";
import trustedRoot from "@marquekey/contracts/sigstore/trusted_root.json" with { type: "json" };
import { bundleFromJSON } from "@sigstore/bundle";
import { TrustedRoot } from "@sigstore/protobuf-specs";
import { toSignedEntity, toTrustMaterial, Verifier } from "@sigstore/verify";
import type { ReleaseTrust } from "../infra/context.ts";

export const OFFICIAL_RELEASE_TRUST: ReleaseTrust = { trustedRoot, ctlogThreshold: 1 };

const TAG_REF = "@refs/tags/";

export function verifyReleaseSignature(
  trust: ReleaseTrust,
  bundleJson: string,
  artifact: Uint8Array,
  repository: string,
): string {
  const bundle = bundleFromJSON(JSON.parse(bundleJson));
  const material = toTrustMaterial(TrustedRoot.fromJSON(trust.trustedRoot));
  const verifier = new Verifier(material, { ctlogThreshold: trust.ctlogThreshold });
  const signer = verifier.verify(toSignedEntity(bundle, Buffer.from(artifact)), {
    subjectAlternativeName: signerIdentity(repository),
    extensions: { issuer: SIGNER_ISSUER },
  });
  const identity = signer.identity?.subjectAlternativeName ?? "";
  return identity.slice(identity.lastIndexOf(TAG_REF) + TAG_REF.length);
}
