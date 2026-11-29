from __future__ import annotations

import base64
import hashlib
from dataclasses import dataclass
from typing import Any

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

from .errors import INVALID_CONFIG, MALFORMED, FormatError
from .grammar import (
    COMPOSITE_ALGORITHM,
    COMPOSITE_PUBLIC_KEY_BYTES,
    COMPOSITE_PUBLIC_KEY_LENGTH,
    ED25519_PUBLIC_KEY_BYTES,
    ED25519_SIGNATURE_BYTES,
    MLDSA65_PUBLIC_KEY_BYTES,
    MODE_DEV,
    MODE_LIVE,
    MODE_TEST,
    PUBLIC_KEY_PREFIX,
)
from .jsonparse import JsonObject

FIELD_PRIME = 2**255 - 19
GROUP_ORDER = 7237005577332262213973186563042994240857116359379907606001950938285454250989
TORSION_Y = (
    0,
    1,
    FIELD_PRIME - 1,
    0x05FC536D880238B13933C6D305ACDFD5F098EFF289F4C345B027B2C28F95E826,
    0x7A03AC9277FDC74EC6CC392CFA53202A0F67100D760B3CBA4FD84D3D706A17C7,
)
PRIVATE_JWK_MEMBERS = ("priv", "d", "seed")
_BASE64URL_ALPHABET = frozenset(b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_")


def encode_base64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def decode_base64url(text: str) -> bytes:
    raw = text.encode("utf-8", "surrogatepass")
    if len(raw) % 4 == 1 or not _BASE64URL_ALPHABET.issuperset(raw):
        raise FormatError(MALFORMED)
    data = base64.urlsafe_b64decode(raw + b"=" * (-len(raw) % 4))
    if encode_base64url(data) != text:
        raise FormatError(MALFORMED)
    return data


def sha256_base64url(data: bytes) -> str:
    return encode_base64url(hashlib.sha256(data).digest())


def is_strict_point(encoded: bytes) -> bool:
    if len(encoded) != ED25519_PUBLIC_KEY_BYTES:
        return False
    y = int.from_bytes(encoded, "little") & ~(1 << 255)
    return y < FIELD_PRIME and y not in TORSION_Y


def verify_ed25519(public_key: bytes, signature: bytes, message: bytes) -> bool:
    if len(signature) != ED25519_SIGNATURE_BYTES or not is_strict_point(public_key) or not is_strict_point(signature[:32]):
        return False
    if int.from_bytes(signature[32:], "little") >= GROUP_ORDER:
        return False
    try:
        Ed25519PublicKey.from_public_bytes(public_key).verify(signature, message)
    except (InvalidSignature, ValueError):
        return False
    return True


def has_strict_ed25519_half(public_key: bytes) -> bool:
    return len(public_key) == COMPOSITE_PUBLIC_KEY_BYTES and is_strict_point(public_key[MLDSA65_PUBLIC_KEY_BYTES:])


def public_key_bytes(text: str) -> bytes:
    if len(text) != COMPOSITE_PUBLIC_KEY_LENGTH:
        raise FormatError(MALFORMED)
    data = decode_base64url(text)
    if len(data) != COMPOSITE_PUBLIC_KEY_BYTES:
        raise FormatError(MALFORMED)
    return data


def thumbprint(public_key: bytes) -> str:
    pub = encode_base64url(public_key)
    return sha256_base64url(('{"alg":"' + COMPOSITE_ALGORITHM + '","kty":"AKP","pub":"' + pub + '"}').encode("ascii"))


def public_key_from_jwk(value: Any) -> bytes:
    if not isinstance(value, JsonObject) or any(value.has(member) for member in PRIVATE_JWK_MEMBERS):
        raise FormatError(MALFORMED)
    kty, alg, pub = value.claim("kty"), value.claim("alg"), value.claim("pub")
    if kty != "AKP" or alg != COMPOSITE_ALGORITHM or not isinstance(pub, str):
        raise FormatError(MALFORMED)
    return public_key_bytes(pub)


@dataclass(frozen=True)
class TrustedRoot:
    kid: str
    mode: str
    public_key: bytes


def decode_public_key(text: object) -> TrustedRoot:
    if not isinstance(text, str):
        raise FormatError(INVALID_CONFIG)
    for mode in (MODE_TEST, MODE_LIVE, MODE_DEV):
        prefix = PUBLIC_KEY_PREFIX + mode + "_"
        if not text.startswith(prefix):
            continue
        try:
            data = public_key_bytes(text[len(prefix) :])
        except FormatError:
            break
        if not has_strict_ed25519_half(data):
            break
        return TrustedRoot(kid=thumbprint(data), mode=mode, public_key=data)
    raise FormatError(INVALID_CONFIG)
