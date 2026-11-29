from __future__ import annotations

from dataclasses import dataclass

from .composite import DOMAIN_JWS, verify_raw
from .errors import CRIT_PRESENT, MALFORMED, TOO_LARGE, TYP_MISMATCH, UNSUPPORTED_ALG, FormatError
from .grammar import COMPOSITE_SIGNATURE_BYTES, COMPOSITE_SIGNATURE_LENGTH, JWS_ALG, LIMIT_JWS_BYTES, is_id, utf8_length
from .jsonparse import JsonObject, parse_json_object
from .keys import decode_base64url


@dataclass(frozen=True)
class CompactJWS:
    kid: str
    payload: JsonObject
    signing_input: bytes
    signature: bytes

    def verify(self, public_key: bytes) -> None:
        verify_raw(public_key, DOMAIN_JWS, self.signing_input, self.signature)


def parse_compact_jws(token: str, typ: str) -> CompactJWS:
    if utf8_length(token) > LIMIT_JWS_BYTES:
        raise FormatError(TOO_LARGE)
    parts = token.split(".")
    if len(parts) != 3:
        raise FormatError(MALFORMED)
    header = parse_json_object(decode_base64url(parts[0]))
    if header.has("crit"):
        raise FormatError(CRIT_PRESENT)
    if header.has("alg") and header.claim("alg") != JWS_ALG:
        raise FormatError(UNSUPPORTED_ALG)
    header_typ = header.claim("typ")
    if isinstance(header_typ, str) and header_typ != typ:
        raise FormatError(TYP_MISMATCH)
    kid = header.claim("kid")
    if len(header.names) != 3 or header.claim("alg") != JWS_ALG or header_typ != typ or not is_id(kid):
        raise FormatError(MALFORMED)
    payload = parse_json_object(decode_base64url(parts[1]))
    if len(parts[2]) != COMPOSITE_SIGNATURE_LENGTH:
        raise FormatError(MALFORMED)
    signature = decode_base64url(parts[2])
    if len(signature) != COMPOSITE_SIGNATURE_BYTES:
        raise FormatError(MALFORMED)
    return CompactJWS(kid=kid, payload=payload, signing_input=(parts[0] + "." + parts[1]).encode("ascii"), signature=signature)
