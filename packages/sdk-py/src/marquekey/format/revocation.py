from __future__ import annotations

from dataclasses import dataclass

from .claims import read_id, read_integer, read_mode, read_object, read_string, read_thumbprint
from .errors import BAD_SIGNATURE, MALFORMED, MODE_MISMATCH, TOO_LARGE, UNKNOWN_ROOT, WRONG_AUDIENCE, FormatError
from .grammar import LIMIT_REVOCATION_ENTRIES, LIMIT_REVOKED_KID_BYTES, TYP_REVOCATION, is_issuer_id
from .jws import parse_compact_jws
from .keys import TrustedRoot


@dataclass(frozen=True)
class RevokedIssuer:
    kid: str
    at: int


@dataclass(frozen=True)
class RevocationClaims:
    iss: str
    aud: str
    mod: str
    iat: int
    seq: int
    revoked: list[RevokedIssuer]


def _read_revoked_issuer(value: object) -> RevokedIssuer:
    entry = read_object(value)
    kid = read_string(entry.claim("kid"), LIMIT_REVOKED_KID_BYTES)
    if not is_issuer_id(kid):
        raise FormatError(MALFORMED)
    return RevokedIssuer(kid=kid, at=read_integer(entry.claim("at")))


def verify_revocation(token: str, product: str, roots: list[TrustedRoot]) -> RevocationClaims:
    jws = parse_compact_jws(token, TYP_REVOCATION)
    root = next((candidate for candidate in roots if candidate.kid == jws.kid), None)
    if root is None:
        raise FormatError(UNKNOWN_ROOT)
    if not jws.verify(root.public_key):
        raise FormatError(BAD_SIGNATURE)
    payload = jws.payload
    iss = read_thumbprint(payload.claim("iss"))
    if iss != root.kid:
        raise FormatError(MALFORMED)
    aud = read_id(payload.claim("aud"))
    if aud != product:
        raise FormatError(WRONG_AUDIENCE)
    mod = read_mode(payload.claim("mod"))
    if mod != root.mode:
        raise FormatError(MODE_MISMATCH)
    iat = read_integer(payload.claim("iat"))
    seq = read_integer(payload.claim("seq"))
    entries = payload.claim("revoked")
    if not isinstance(entries, list):
        raise FormatError(MALFORMED)
    if len(entries) > LIMIT_REVOCATION_ENTRIES:
        raise FormatError(TOO_LARGE)
    revoked = [_read_revoked_issuer(entry) for entry in entries]
    return RevocationClaims(iss=iss, aud=aud, mod=mod, iat=iat, seq=seq, revoked=revoked)
