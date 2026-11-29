from __future__ import annotations

from collections.abc import Sequence

from . import verify as _verify
from .certificate import CertificateClaims
from .errors import FormatError
from .grammar import RECENT_REQS_MAX, Term
from .leaf import ArtifactFile, ArtifactManifestClaims, LicenseClaims
from .state import DatedDocument, DocumentState, State, StoredRevocation, evaluate_document_state
from .verify import ArtifactManifestVerification, BundleOptions, LicenseVerification, RevocationListVerification


def verify_bundle(bundle: str, options: BundleOptions) -> LicenseVerification:
    return _verify.verify_license_bundle(bundle, options)


def verify_artifact_manifest_bundle(bundle: str, options: BundleOptions) -> ArtifactManifestVerification:
    return _verify.verify_artifact_manifest_bundle(bundle, options)


def verify_revocation_list(
    token: str, *, product: str, roots: Sequence[str], mod: str, revocations: dict[str, StoredRevocation] | None = None
) -> RevocationListVerification:
    return _verify.verify_revocation_list(token, product, roots, mod, revocations or {})


__all__ = [
    "RECENT_REQS_MAX",
    "ArtifactFile",
    "ArtifactManifestClaims",
    "ArtifactManifestVerification",
    "BundleOptions",
    "CertificateClaims",
    "DatedDocument",
    "DocumentState",
    "FormatError",
    "LicenseClaims",
    "LicenseVerification",
    "RevocationListVerification",
    "State",
    "StoredRevocation",
    "Term",
    "evaluate_document_state",
    "verify_artifact_manifest_bundle",
    "verify_bundle",
    "verify_revocation_list",
]
