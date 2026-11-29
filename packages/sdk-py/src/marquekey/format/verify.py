from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field

from .bundle import BundleParts, parse_bundle
from .certificate import CertificateClaims, ResolvedConfig, VerifiedCertificate, verify_certificate
from .errors import (
    INVALID_CONFIG,
    REASON_ISSUER_REVOKED,
    STALE_DOCUMENT,
    STATUS_EXPIRED,
    WARNING_DEV_ROOT_IGNORED,
    WARNING_REVOCATION_IGNORED,
    FormatError,
)
from .grammar import (
    CAPABILITY_ARTIFACT_SIGN,
    CAPABILITY_LICENSE_ISSUE,
    LIMIT_ROOTS,
    MODE_DEV,
    TYP_ARTIFACT_MANIFEST,
    TYP_LICENSE,
    is_id,
    is_issuer_id,
    is_mode,
    is_thumbprint,
)
from .jsonparse import is_counter
from .keys import TrustedRoot, decode_public_key
from .leaf import ArtifactManifestClaims, LeafContext, LicenseClaims, verify_artifact_manifest, verify_license
from .revocation import RevocationClaims, verify_revocation
from .state import (
    DatedDocument,
    State,
    StoredRevocation,
    evaluate_bound,
    evaluate_document_state,
    is_stale,
    is_valid_revocations,
    observe,
    remember,
)


@dataclass(frozen=True)
class BundleOptions:
    product: str
    roots: Sequence[str]
    now: int
    dev_root: str | None = None
    instance: str | None = None
    revoked_issuers: Sequence[str] = ()
    state: State = field(default_factory=State)
    installed: bool = False
    from_file: bool = False


@dataclass(frozen=True)
class Verification:
    status: str
    reason: str | None
    grace_until: int
    warnings: list[str]
    certificate: CertificateClaims
    state: State


@dataclass(frozen=True)
class LicenseVerification(Verification):
    license: LicenseClaims
    features: list[str]
    limits: dict[str, int]


@dataclass(frozen=True)
class ArtifactManifestVerification(Verification):
    manifest: ArtifactManifestClaims


@dataclass(frozen=True)
class RevocationListVerification:
    revoked: list[str]
    revocations: dict[str, StoredRevocation]
    warnings: list[str]


def _resolve_roots(texts: Sequence[str]) -> tuple[list[TrustedRoot], str]:
    if not 0 < len(texts) <= LIMIT_ROOTS:
        raise FormatError(INVALID_CONFIG)
    roots = [decode_public_key(text) for text in texts]
    mode = roots[0].mode
    if mode == MODE_DEV or any(root.mode != mode for root in roots):
        raise FormatError(INVALID_CONFIG)
    return roots, mode


def _resolve_config(options: BundleOptions, honor_dev_root: bool) -> tuple[ResolvedConfig, list[TrustedRoot]]:
    if not is_id(options.product):
        raise FormatError(INVALID_CONFIG)
    if options.instance is not None and not is_thumbprint(options.instance):
        raise FormatError(INVALID_CONFIG)
    if not is_counter(options.now) or not options.state.is_valid():
        raise FormatError(INVALID_CONFIG)
    if not all(is_issuer_id(kid) for kid in options.revoked_issuers):
        raise FormatError(INVALID_CONFIG)
    roots, mode = _resolve_roots(options.roots)
    if not honor_dev_root:
        return ResolvedConfig(options.product, mode, roots, options.instance), roots
    dev_root = decode_public_key(options.dev_root)
    if dev_root.mode != MODE_DEV or any(root.kid == dev_root.kid for root in roots):
        raise FormatError(INVALID_CONFIG)
    return ResolvedConfig(options.product, mode, [*roots, dev_root], options.instance), roots


@dataclass
class _KeptList:
    claims: RevocationClaims
    token: str


def _revocations_by_root(
    stored: dict[str, StoredRevocation],
    bundled: str | None,
    product: str,
    roots: list[TrustedRoot],
    known_kids: list[str],
    warnings: set[str],
) -> dict[str, _KeptList]:
    kept: dict[str, _KeptList] = {}
    for kid, entry in stored.items():
        if kid not in known_kids:
            continue
        try:
            claims = verify_revocation(entry.token, product, roots)
        except FormatError:
            warnings.add(WARNING_REVOCATION_IGNORED)
            continue
        if claims.iss != kid:
            warnings.add(WARNING_REVOCATION_IGNORED)
            continue
        kept[kid] = _KeptList(claims, entry.token)
    if bundled is None:
        return kept
    try:
        claims = verify_revocation(bundled, product, roots)
    except FormatError:
        warnings.add(WARNING_REVOCATION_IGNORED)
        return kept
    previous = kept.get(claims.iss)
    if previous is None or claims.seq > previous.claims.seq:
        kept[claims.iss] = _KeptList(claims, bundled)
    return kept


def _revoked_by(kept: dict[str, _KeptList], leaf_mode: str, static: Sequence[str]) -> set[str]:
    revoked = set(static)
    for entry in kept.values():
        if entry.claims.mod == leaf_mode:
            revoked.update(issuer.kid for issuer in entry.claims.revoked)
    return revoked


def _stored_of(kept: dict[str, _KeptList]) -> dict[str, StoredRevocation]:
    return {kid: StoredRevocation(seq=entry.claims.seq, token=entry.token) for kid, entry in kept.items()}


@dataclass
class _Chain:
    config: ResolvedConfig
    certificate: VerifiedCertificate
    parts: BundleParts
    standard: list[TrustedRoot]
    warnings: set[str]

    def revoked(self, options: BundleOptions, leaf_mode: str) -> tuple[bool, dict[str, StoredRevocation]]:
        known_kids = [root.kid for root in self.config.roots]
        kept = _revocations_by_root(options.state.revocations, self.parts.revocation, options.product, self.standard, known_kids, self.warnings)
        revoked = _revoked_by(kept, leaf_mode, options.revoked_issuers)
        return self.certificate.claims.sub in revoked, _stored_of(kept)


def _verify_chain(bundle: str, options: BundleOptions, leaf_typ: str, capability: str, dev_root_honored: bool) -> _Chain:
    warnings: set[str] = set()
    honor_dev_root = options.dev_root is not None and dev_root_honored
    if options.dev_root is not None and not honor_dev_root:
        warnings.add(WARNING_DEV_ROOT_IGNORED)
    config, standard = _resolve_config(options, honor_dev_root)
    parts = parse_bundle(bundle, leaf_typ)
    certificate = verify_certificate(parts.certificate, config, capability, options.now, options.installed)
    warnings.update(certificate.warnings)
    return _Chain(config, certificate, parts, standard, warnings)


def verify_license_bundle(bundle: str, options: BundleOptions, dev_root_honored: bool = False) -> LicenseVerification:
    if (options.installed or options.from_file) and options.instance is None:
        raise FormatError(INVALID_CONFIG)
    chain = _verify_chain(bundle, options, TYP_LICENSE, CAPABILITY_LICENSE_ISSUE, dev_root_honored)
    context = LeafContext(chain.config, options.now, options.installed, options.from_file, options.state.recent_reqs)
    license, warnings = verify_license(chain.parts.leaf, chain.certificate, context)
    chain.warnings.update(warnings)
    is_revoked, stored = chain.revoked(options, license.mod)
    if not options.installed and not is_revoked and is_stale(options.state, license.sub, license.iat):
        raise FormatError(STALE_DOCUMENT)
    document = DatedDocument(iat=license.iat, exp=license.exp, grace=license.grace)
    status, state = evaluate_bound(document, license.req, chain.certificate.claims, is_revoked, options.state, options.now, options.installed)
    state.revocations = stored
    if status.status != STATUS_EXPIRED:
        remember(state, license.sub, license.iat)
    observe(state, options.now, status.grace_until)
    revoked_issuer = status.reason == REASON_ISSUER_REVOKED
    return LicenseVerification(
        status=status.status,
        reason=status.reason,
        grace_until=status.grace_until,
        warnings=sorted(chain.warnings),
        certificate=chain.certificate.claims,
        state=state,
        license=license,
        features=[] if revoked_issuer else list(license.features),
        limits={} if revoked_issuer else dict(license.limits),
    )


def verify_artifact_manifest_bundle(bundle: str, options: BundleOptions, dev_root_honored: bool = False) -> ArtifactManifestVerification:
    chain = _verify_chain(bundle, options, TYP_ARTIFACT_MANIFEST, CAPABILITY_ARTIFACT_SIGN, dev_root_honored)
    context = LeafContext(chain.config, options.now, options.installed, False, [])
    manifest, warnings = verify_artifact_manifest(chain.parts.leaf, chain.certificate, context)
    chain.warnings.update(warnings)
    is_revoked, stored = chain.revoked(options, manifest.mod)
    channel_name = manifest.channel + "/" + manifest.name
    if not options.installed and not is_revoked:
        stored_pub = options.state.max_pub_by_channel_name.get(channel_name)
        if stored_pub is not None and manifest.pub < stored_pub or is_stale(options.state, manifest.sub, manifest.iat):
            raise FormatError(STALE_DOCUMENT)
    status = evaluate_document_state(DatedDocument(iat=manifest.iat, exp=manifest.exp), chain.certificate.claims, is_revoked, options.state, options.now)
    state = options.state.clone()
    state.revocations = stored
    if status.status != STATUS_EXPIRED:
        remember(state, manifest.sub, manifest.iat)
        state.max_pub_by_channel_name[channel_name] = max(state.max_pub_by_channel_name.get(channel_name, 0), manifest.pub)
    observe(state, options.now, status.grace_until)
    return ArtifactManifestVerification(
        status=status.status,
        reason=status.reason,
        grace_until=status.grace_until,
        warnings=sorted(chain.warnings),
        certificate=chain.certificate.claims,
        state=state,
        manifest=manifest,
    )


def verify_revocation_list(token: str, product: str, roots: Sequence[str], mod: str, revocations: dict[str, StoredRevocation]) -> RevocationListVerification:
    if not is_mode(mod) or not is_valid_revocations(revocations) or not is_id(product):
        raise FormatError(INVALID_CONFIG)
    trusted, _ = _resolve_roots(roots)
    known_kids = [root.kid for root in trusted]
    warnings: set[str] = set()
    kept = _revocations_by_root(revocations, token, product, trusted, known_kids, warnings)
    revoked = _revoked_by(kept, mod, ())
    return RevocationListVerification(revoked=sorted(revoked), revocations=_stored_of(kept), warnings=sorted(warnings))
