from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from .certificate import CertificateClaims, ResolvedConfig, VerifiedCertificate
from .claims import (
    is_future_iat,
    read_dates,
    read_feature,
    read_id,
    read_integer,
    read_limits,
    read_mode,
    read_object,
    read_printable,
    read_slug,
    read_string,
    read_thumbprint,
    read_unique_list,
)
from .errors import (
    BAD_SIGNATURE,
    CAUSE_REQUEST_MISMATCH,
    INSTANCE_MISMATCH,
    INVALID_SRC,
    ISSUER_CEILING_EXCEEDED,
    MALFORMED,
    MODE_MISMATCH,
    NOT_YET_VALID,
    TOO_LARGE,
    WARNING_CLOCK_SKEW,
    WRONG_AUDIENCE,
    FormatError,
)
from .grammar import (
    ANY_FEATURE,
    CLOCK_TOLERANCE_SECONDS,
    DEV_DOCUMENT_MAX_LIFETIME,
    LIMIT_FEATURES,
    LIMIT_MANIFEST_FILES,
    LIMIT_META_BYTES,
    LIMIT_META_DEPTH,
    LIMIT_NAME_BYTES,
    LIMIT_VERSION_BYTES,
    MODE_DEV,
    RELEASE_ID_PATTERN,
    SHA256_HEX_PATTERN,
    TERM_FIXED,
    TYP_ARTIFACT_MANIFEST,
    TYP_LICENSE,
    Term,
    is_install_path,
    is_license_source,
    meta_depth,
    term_of,
)
from .jsonparse import JsonObject
from .jws import parse_compact_jws


@dataclass(frozen=True)
class LeafContext:
    config: ResolvedConfig
    now: int
    installed: bool
    from_file: bool
    recent_reqs: list[str]


@dataclass(frozen=True)
class LicenseClaims:
    iss: str
    aud: str
    sub: str
    jti: str
    mod: str
    jkt: str
    iat: int
    nbf: int
    exp: int
    grace: int
    cte: int | None
    plan: str
    cus: str
    cus_name: str | None
    features: list[str]
    limits: dict[str, int]
    term: Term
    src: str
    meta: bytes | None
    msv: int | None
    req: str | None


@dataclass(frozen=True)
class ArtifactFile:
    path: str
    size: int
    sha256: str


@dataclass(frozen=True)
class ArtifactManifestClaims:
    iss: str
    aud: str
    mod: str
    sub: str
    name: str
    iat: int
    nbf: int
    exp: int
    version: str
    channel: str
    pub: int
    files: list[ArtifactFile]


def _verify_envelope(token: str, typ: str, certificate: VerifiedCertificate, config: ResolvedConfig) -> tuple[JsonObject, str, str, str]:
    issuer = certificate.claims
    jws = parse_compact_jws(token, typ)
    if not jws.verify(certificate.public_key):
        raise FormatError(BAD_SIGNATURE)
    payload = jws.payload
    iss = read_id(payload.claim("iss"))
    if iss != jws.kid or iss != issuer.sub:
        raise FormatError(MALFORMED)
    aud = read_id(payload.claim("aud"))
    if aud != issuer.aud or issuer.aud != config.product:
        raise FormatError(WRONG_AUDIENCE)
    mod = read_mode(payload.claim("mod"))
    if mod != issuer.mod:
        raise FormatError(MODE_MISMATCH)
    return payload, iss, aud, mod


def _check_dates(mod: str, iat: int, nbf: int, exp: int, issuer: CertificateClaims, context: LeafContext) -> list[str]:
    too_long_for_dev = mod == MODE_DEV and exp - iat > DEV_DOCUMENT_MAX_LIFETIME
    if exp - iat > issuer.mdl or exp > issuer.exp or too_long_for_dev:
        raise FormatError(ISSUER_CEILING_EXCEEDED)
    if not context.installed and context.now < nbf - CLOCK_TOLERANCE_SECONDS:
        raise FormatError(NOT_YET_VALID)
    return [WARNING_CLOCK_SKEW] if is_future_iat(iat, context.now) else []


def _read_term(value: Any) -> Term:
    term = read_object(value)
    kind = term.claim("kind")
    if not isinstance(kind, str):
        raise FormatError(MALFORMED)
    interval = term.claim("interval") if term.has("interval") else None
    if term.has("interval") and not isinstance(interval, str):
        raise FormatError(MALFORMED)
    return term_of(kind, interval)


def _optional(payload: JsonObject, name: str, read: Any) -> Any:
    return read(payload.claim(name)) if payload.has(name) else None


def _exceeds_ceilings(claims: LicenseClaims, issuer: CertificateClaims) -> bool:
    if ANY_FEATURE not in issuer.features and any(feature not in issuer.features for feature in claims.features):
        return True
    for key, ceiling in issuer.limits.items():
        if key not in claims.limits or claims.limits[key] > ceiling:
            return True
    return claims.cte is not None and claims.exp > claims.cte


def verify_license(token: str, certificate: VerifiedCertificate, context: LeafContext) -> tuple[LicenseClaims, list[str]]:
    payload, iss, aud, mod = _verify_envelope(token, TYP_LICENSE, certificate, context.config)
    sub = read_id(payload.claim("sub"))
    jti = read_id(payload.claim("jti"))
    jkt = read_thumbprint(read_object(payload.claim("cnf")).claim("jkt"))
    iat, nbf, exp = read_dates(payload)
    grace = read_integer(payload.claim("grace"))
    plan = read_id(payload.claim("plan"))
    cus = read_id(payload.claim("cus"))
    features = read_unique_list(payload.claim("features"), LIMIT_FEATURES, read_feature)
    limits = read_limits(payload.claim("limits"))
    src = payload.claim("src")
    if not isinstance(src, str):
        raise FormatError(MALFORMED)
    term = _optional(payload, "term", _read_term) or Term(TERM_FIXED)
    cte = _optional(payload, "cte", read_integer)
    cus_name = _optional(payload, "cus_name", lambda value: read_string(value, LIMIT_NAME_BYTES))
    meta = _optional(payload, "meta", read_object)
    msv = _optional(payload, "msv", read_integer)
    if msv == 0:
        raise FormatError(MALFORMED)
    req = _optional(payload, "req", read_thumbprint)
    if msv is not None and meta is None:
        raise FormatError(MALFORMED)
    claims = LicenseClaims(
        iss=iss,
        aud=aud,
        sub=sub,
        jti=jti,
        mod=mod,
        jkt=jkt,
        iat=iat,
        nbf=nbf,
        exp=exp,
        grace=grace,
        cte=cte,
        plan=plan,
        cus=cus,
        cus_name=cus_name,
        features=features,
        limits=limits,
        term=term,
        src=src,
        meta=None if meta is None else meta.raw,
        msv=msv,
        req=req,
    )
    if _exceeds_ceilings(claims, certificate.claims):
        raise FormatError(ISSUER_CEILING_EXCEEDED)
    warnings = _check_dates(mod, iat, nbf, exp, certificate.claims, context)
    if context.config.instance is not None and jkt != context.config.instance:
        raise FormatError(INSTANCE_MISMATCH)
    if context.from_file and req is not None and req not in context.recent_reqs:
        raise FormatError(INSTANCE_MISMATCH, CAUSE_REQUEST_MISMATCH)
    if not is_license_source(src):
        raise FormatError(INVALID_SRC)
    if meta is not None and (len(meta.raw) > LIMIT_META_BYTES or meta_depth(meta) > LIMIT_META_DEPTH):
        raise FormatError(TOO_LARGE)
    return claims, warnings


def _read_artifact_file(value: Any) -> ArtifactFile:
    entry = read_object(value)
    path = entry.claim("path")
    if not isinstance(path, str) or not is_install_path(path):
        raise FormatError(MALFORMED)
    sha = entry.claim("sha256")
    if not isinstance(sha, str) or SHA256_HEX_PATTERN.fullmatch(sha) is None:
        raise FormatError(MALFORMED)
    return ArtifactFile(path=path, size=read_integer(entry.claim("size")), sha256=sha)


def verify_artifact_manifest(token: str, certificate: VerifiedCertificate, context: LeafContext) -> tuple[ArtifactManifestClaims, list[str]]:
    payload, iss, aud, mod = _verify_envelope(token, TYP_ARTIFACT_MANIFEST, certificate, context.config)
    sub = read_id(payload.claim("sub"))
    iat = read_integer(payload.claim("iat"))
    exp = read_integer(payload.claim("exp"))
    nbf = read_integer(payload.claim("nbf")) if payload.has("nbf") else iat
    if RELEASE_ID_PATTERN.fullmatch(sub) is None or iat > exp or nbf > exp:
        raise FormatError(MALFORMED)
    name = read_slug(payload.claim("name"))
    version = read_printable(payload.claim("version"), LIMIT_VERSION_BYTES)
    if version == "":
        raise FormatError(MALFORMED)
    channel = read_slug(payload.claim("channel"))
    pub = read_integer(payload.claim("pub"))
    entries = payload.claim("files")
    if not isinstance(entries, list):
        raise FormatError(MALFORMED)
    if len(entries) > LIMIT_MANIFEST_FILES:
        raise FormatError(TOO_LARGE)
    files = [_read_artifact_file(entry) for entry in entries]
    folded = [file.path.lower() for file in files]
    if len(set(folded)) != len(folded):
        raise FormatError(MALFORMED)
    claims = ArtifactManifestClaims(
        iss=iss,
        aud=aud,
        mod=mod,
        sub=sub,
        name=name,
        iat=iat,
        nbf=nbf,
        exp=exp,
        version=version,
        channel=channel,
        pub=pub,
        files=files,
    )
    return claims, _check_dates(mod, iat, nbf, exp, certificate.claims, context)
