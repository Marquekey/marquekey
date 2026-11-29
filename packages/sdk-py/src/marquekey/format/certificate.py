from __future__ import annotations

from dataclasses import dataclass, field

from .claims import (
    is_future_iat,
    read_ceiling_features,
    read_dates,
    read_feature,
    read_id,
    read_integer,
    read_issuer_id,
    read_limits,
    read_mode,
    read_object,
    read_string,
    read_thumbprint,
    read_unique_list,
)
from .errors import (
    BAD_SIGNATURE,
    ISSUER_CAPABILITY_MISSING,
    MALFORMED,
    MODE_MISMATCH,
    NOT_YET_VALID,
    UNKNOWN_ROOT,
    WARNING_CLOCK_SKEW,
    WRONG_AUDIENCE,
    FormatError,
)
from .grammar import CLOCK_TOLERANCE_SECONDS, LIMIT_CAPABILITIES, LIMIT_NAME_BYTES, MODE_LIVE, MODE_TEST, TYP_ISSUER
from .jws import parse_compact_jws
from .keys import TrustedRoot, public_key_from_jwk


@dataclass(frozen=True)
class CertificateClaims:
    iss: str
    sub: str
    aud: str
    mod: str
    iat: int
    nbf: int
    exp: int
    grace: int
    cap: list[str]
    features: list[str]
    limits: dict[str, int]
    mdl: int
    mac: int
    name: str | None


@dataclass(frozen=True)
class VerifiedCertificate:
    claims: CertificateClaims
    public_key: bytes
    warnings: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class ResolvedConfig:
    product: str
    mode: str
    roots: list[TrustedRoot]
    instance: str | None


def verify_certificate(token: str, config: ResolvedConfig, capability: str, now: int, installed: bool) -> VerifiedCertificate:
    jws = parse_compact_jws(token, TYP_ISSUER)
    payload = jws.payload
    root = next((candidate for candidate in config.roots if candidate.kid == jws.kid), None)
    if root is None:
        claimed = payload.claim("mod")
        if claimed in (MODE_TEST, MODE_LIVE) and claimed != config.mode:
            raise FormatError(MODE_MISMATCH)
        raise FormatError(UNKNOWN_ROOT)
    if not jws.verify(root.public_key):
        raise FormatError(BAD_SIGNATURE)
    iss = read_thumbprint(payload.claim("iss"))
    if iss != root.kid:
        raise FormatError(MALFORMED)
    aud = read_id(payload.claim("aud"))
    if aud != config.product:
        raise FormatError(WRONG_AUDIENCE)
    mod = read_mode(payload.claim("mod"))
    if mod != root.mode:
        raise FormatError(MODE_MISMATCH)
    sub = read_issuer_id(payload.claim("sub"))
    cnf = read_object(payload.claim("cnf"))
    public_key = public_key_from_jwk(cnf.claim("jwk"))
    iat, nbf, exp = read_dates(payload)
    grace = read_integer(payload.claim("grace"))
    mdl = read_integer(payload.claim("mdl"))
    mac = read_integer(payload.claim("mac"))
    cap = read_unique_list(payload.claim("cap"), LIMIT_CAPABILITIES, read_feature)
    name = read_string(payload.claim("name"), LIMIT_NAME_BYTES) if payload.has("name") else None
    if capability not in cap:
        raise FormatError(ISSUER_CAPABILITY_MISSING)
    features = read_ceiling_features(payload.claim("features"))
    limits = read_limits(payload.claim("limits"))
    claims = CertificateClaims(
        iss=iss,
        sub=sub,
        aud=aud,
        mod=mod,
        iat=iat,
        nbf=nbf,
        exp=exp,
        grace=grace,
        cap=cap,
        features=features,
        limits=limits,
        mdl=mdl,
        mac=mac,
        name=name,
    )
    if not installed and now < nbf - CLOCK_TOLERANCE_SECONDS:
        raise FormatError(NOT_YET_VALID)
    warnings = [WARNING_CLOCK_SKEW] if is_future_iat(iat, now) else []
    return VerifiedCertificate(claims=claims, public_key=public_key, warnings=warnings)
