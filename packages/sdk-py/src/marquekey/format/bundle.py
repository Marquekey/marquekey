from __future__ import annotations

from dataclasses import dataclass

from .errors import MALFORMED, TOO_LARGE, TYP_MISMATCH, UNSUPPORTED_VERSION, FormatError
from .grammar import (
    BUNDLE_PREFIX,
    BUNDLE_SEPARATOR,
    BUNDLE_TEXT_PATTERN,
    LIMIT_BUNDLE_BYTES,
    TYP_ISSUER,
    TYP_REVOCATION,
    utf8_length,
)
from .jws import parse_compact_jws


@dataclass(frozen=True)
class BundleParts:
    leaf_typ: str
    certificate: str
    leaf: str
    revocation: str | None


def parse_bundle(text: str, leaf_typ: str) -> BundleParts:
    trimmed = text.strip(" \t\r\n")
    if utf8_length(trimmed) > LIMIT_BUNDLE_BYTES:
        raise FormatError(TOO_LARGE)
    prefix = trimmed.split(BUNDLE_SEPARATOR, 1)[0]
    if prefix == "":
        raise FormatError(MALFORMED)
    if prefix != BUNDLE_PREFIX:
        raise FormatError(UNSUPPORTED_VERSION)
    if BUNDLE_TEXT_PATTERN.fullmatch(trimmed) is None:
        raise FormatError(MALFORMED)
    parts = trimmed.split(BUNDLE_SEPARATOR)[1:]
    if not 2 <= len(parts) <= 3 or "" in parts:
        raise FormatError(MALFORMED)
    revocation = parts[2] if len(parts) == 3 else None
    parse_compact_jws(parts[0], TYP_ISSUER)
    parse_compact_jws(parts[1], leaf_typ)
    if revocation is not None:
        try:
            parse_compact_jws(revocation, TYP_REVOCATION)
        except FormatError as error:
            if error.code == TYP_MISMATCH:
                raise
    return BundleParts(leaf_typ=leaf_typ, certificate=parts[0], leaf=parts[1], revocation=revocation)
