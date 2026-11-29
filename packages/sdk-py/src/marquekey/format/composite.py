from __future__ import annotations

import functools
from typing import Any

from cryptography.exceptions import InvalidSignature, UnsupportedAlgorithm

from .errors import BAD_SIGNATURE, CAUSE_RUNTIME_WITHOUT_MLDSA, INVALID_CONFIG, MALFORMED, FormatError
from .grammar import (
    COMPOSITE_ALGORITHM,
    COMPOSITE_PUBLIC_KEY_BYTES,
    COMPOSITE_SIGNATURE_BYTES,
    MLDSA65_PUBLIC_KEY_BYTES,
    MLDSA65_SIGNATURE_BYTES,
)
from .keys import decode_base64url, verify_ed25519

ALGORITHM = COMPOSITE_ALGORITHM
DOMAIN_JWS = "jws:v1"
DOMAIN_INSTANCE_REQUEST = "instance-request:v1"
DOMAIN_RELAY_BATCH = "relay-batch:v1"
DOMAIN_ROOT_FILE = "root-file:v1"
DOMAIN_KEY_PROOF = "key-proof:v1"
DOMAINS = (DOMAIN_JWS, DOMAIN_INSTANCE_REQUEST, DOMAIN_RELAY_BATCH, DOMAIN_ROOT_FILE, DOMAIN_KEY_PROOF)


@functools.cache
def _mldsa65_public_key_class() -> Any:
    try:
        from cryptography.hazmat.primitives.asymmetric.mldsa import MLDSA65PublicKey

        MLDSA65PublicKey.from_public_bytes(bytes(MLDSA65_PUBLIC_KEY_BYTES))
    except (ImportError, UnsupportedAlgorithm, ValueError):
        return None
    return MLDSA65PublicKey


def check_runtime() -> None:
    if _mldsa65_public_key_class() is None:
        raise FormatError(INVALID_CONFIG, CAUSE_RUNTIME_WITHOUT_MLDSA)


def composite_message(domain: str, message: bytes) -> bytes:
    return f"{ALGORITHM}\n{domain}\n".encode() + message


def verify_mldsa65(public_key: bytes, signature: bytes, message: bytes) -> bool:
    try:
        _mldsa65_public_key_class().from_public_bytes(public_key).verify(signature, message)
    except (InvalidSignature, ValueError):
        return False
    return True


def _decode_exact(text: str, length: int) -> bytes:
    if not isinstance(text, str):
        raise FormatError(MALFORMED)
    data = decode_base64url(text)
    if len(data) != length:
        raise FormatError(MALFORMED)
    return data


def verify(public_key: str, domain: str, message: bytes, signature: str) -> None:
    check_runtime()
    if domain not in DOMAINS:
        raise FormatError(INVALID_CONFIG)
    raw_key = _decode_exact(public_key, COMPOSITE_PUBLIC_KEY_BYTES)
    raw_signature = _decode_exact(signature, COMPOSITE_SIGNATURE_BYTES)
    verify_raw(raw_key, domain, message, raw_signature)


def verify_raw(raw_key: bytes, domain: str, message: bytes, raw_signature: bytes) -> None:
    check_runtime()
    if domain not in DOMAINS:
        raise FormatError(INVALID_CONFIG)
    if len(raw_key) != COMPOSITE_PUBLIC_KEY_BYTES or len(raw_signature) != COMPOSITE_SIGNATURE_BYTES:
        raise FormatError(MALFORMED)
    signed = composite_message(domain, message)
    is_mldsa_valid = verify_mldsa65(raw_key[:MLDSA65_PUBLIC_KEY_BYTES], raw_signature[:MLDSA65_SIGNATURE_BYTES], signed)
    is_ed25519_valid = verify_ed25519(raw_key[MLDSA65_PUBLIC_KEY_BYTES:], raw_signature[MLDSA65_SIGNATURE_BYTES:], signed)
    if not (is_mldsa_valid and is_ed25519_valid):
        raise FormatError(BAD_SIGNATURE)
