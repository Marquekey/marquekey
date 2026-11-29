from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from .jsonparse import JsonObject

MODE_TEST = "test"
MODE_LIVE = "live"
MODE_DEV = "dev"
MODES = (MODE_TEST, MODE_LIVE, MODE_DEV)

TYP_ISSUER = "issuer+jwt"
TYP_LICENSE = "license+jwt"
TYP_REVOCATION = "revocation+jwt"
TYP_ARTIFACT_MANIFEST = "artifact-manifest+jwt"

CAPABILITY_LICENSE_ISSUE = "license.issue"
CAPABILITY_ARTIFACT_SIGN = "artifact.sign"

LIMIT_JWS_BYTES = 98304
LIMIT_BUNDLE_BYTES = 294928
LIMIT_META_BYTES = 4096
LIMIT_META_DEPTH = 2
LIMIT_FEATURES = 256
LIMIT_LIMITS = 64
LIMIT_MANIFEST_FILES = 256
LIMIT_KEY_BYTES = 128
LIMIT_ROOTS = 8
LIMIT_REVOCATION_ENTRIES = 500
LIMIT_REVOKED_KID_BYTES = 40
LIMIT_CAPABILITIES = 16
LIMIT_NAME_BYTES = 200
LIMIT_VERSION_BYTES = 64
LIMIT_SOURCE_URL_BYTES = 2048
LIMIT_INSTALL_PATH_BYTES = 1024
RECENT_REQS_MAX = 8

CLOCK_TOLERANCE_SECONDS = 300
CLOCK_ROLLBACK_SECONDS = 86400
DEV_DOCUMENT_MAX_LIFETIME = 2592000

ANY_FEATURE = "*"
INSTANCE_TARGET_ANCHOR = "/v1/instance/"
BUNDLE_PREFIX = "mkb1"
BUNDLE_SEPARATOR = "~"
PUBLIC_KEY_PREFIX = "mk_pub_"
COMPOSITE_ALGORITHM = "mldsa65-ed25519"
JWS_ALG = COMPOSITE_ALGORITHM
ED25519_PUBLIC_KEY_BYTES = 32
ED25519_SIGNATURE_BYTES = 64
MLDSA65_PUBLIC_KEY_BYTES = 1952
MLDSA65_SIGNATURE_BYTES = 3309
COMPOSITE_PUBLIC_KEY_BYTES = MLDSA65_PUBLIC_KEY_BYTES + ED25519_PUBLIC_KEY_BYTES
COMPOSITE_SIGNATURE_BYTES = MLDSA65_SIGNATURE_BYTES + ED25519_SIGNATURE_BYTES
COMPOSITE_PUBLIC_KEY_LENGTH = (COMPOSITE_PUBLIC_KEY_BYTES * 4 + 2) // 3
COMPOSITE_SIGNATURE_LENGTH = (COMPOSITE_SIGNATURE_BYTES * 4 + 2) // 3

ID_PATTERN = re.compile(r"[A-Za-z0-9_.:-]+")
FEATURE_PATTERN = re.compile(r"[a-z][a-zA-Z0-9_-]*(\.[a-zA-Z0-9_-]+){0,3}")
ISSUER_ID_PATTERN = re.compile(r"[a-z]{2,5}_[0-7][0-9A-HJKMNP-TV-Z]{25}")
RELEASE_ID_PATTERN = re.compile(r"art_[0-7][0-9A-HJKMNP-TV-Z]{25}")
THUMBPRINT_PATTERN = re.compile(r"[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]")
SHA256_HEX_PATTERN = re.compile(r"[0-9a-f]{64}")
SLUG_PATTERN = re.compile(r"[a-z0-9][a-z0-9-]{0,39}")
PRINTABLE_PATTERN = re.compile(r"[\x20-\x7E]*")
RELATIVE_PATH_PATTERN = re.compile(r"[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*")
RESERVED_NAME_PATTERN = re.compile(r"(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?", re.IGNORECASE | re.ASCII | re.DOTALL)
TERM_INTERVAL_PATTERN = re.compile(r"P[1-9][0-9]{0,3}[DMY]")
BUNDLE_TEXT_PATTERN = re.compile(r"[A-Za-z0-9._~-]*")
SOURCE_URL_PATTERN = re.compile(r"(https://[a-z0-9-]+(\.[a-z0-9-]+)*|http://(localhost|127\.0\.0\.1|\[::1\]))(:([1-9][0-9]{0,4}))?(/[A-Za-z0-9._~-]+)*")


def utf8_length(text: str) -> int:
    return len(text.encode("utf-8", "surrogatepass"))


def is_mode(value: object) -> bool:
    return isinstance(value, str) and value in MODES


def is_id(value: object) -> bool:
    return isinstance(value, str) and utf8_length(value) <= LIMIT_KEY_BYTES and ID_PATTERN.fullmatch(value) is not None


def is_issuer_id(value: object) -> bool:
    return isinstance(value, str) and ISSUER_ID_PATTERN.fullmatch(value) is not None


def is_thumbprint(value: object) -> bool:
    return isinstance(value, str) and THUMBPRINT_PATTERN.fullmatch(value) is not None


def is_slug(value: object) -> bool:
    return isinstance(value, str) and SLUG_PATTERN.fullmatch(value) is not None


def is_limit_key(value: object) -> bool:
    return isinstance(value, str) and utf8_length(value) <= LIMIT_KEY_BYTES and FEATURE_PATTERN.fullmatch(value) is not None


def is_source_url(text: str) -> bool:
    if utf8_length(text) > LIMIT_SOURCE_URL_BYTES:
        return False
    match = SOURCE_URL_PATTERN.fullmatch(text)
    if match is None:
        return False
    port = match.group(5) or ""
    return port == "" or len(port) < 5 or port <= "65535"


def is_license_source(text: str) -> bool:
    return is_source_url(text) and INSTANCE_TARGET_ANCHOR not in text + "/"


def is_install_path(path: str) -> bool:
    if utf8_length(path) > LIMIT_INSTALL_PATH_BYTES or RELATIVE_PATH_PATTERN.fullmatch(path) is None:
        return False
    return not any(segment.endswith(".") or RESERVED_NAME_PATTERN.fullmatch(segment) for segment in path.split("/"))


@dataclass(frozen=True)
class Term:
    kind: str
    interval: str | None = None


TERM_SUBSCRIPTION = "subscription"
TERM_PERPETUAL = "perpetual"
TERM_TRIAL = "trial"
TERM_FIXED = "fixed"


def term_of(kind: str, interval: str | None) -> Term:
    if kind in (TERM_PERPETUAL, TERM_TRIAL):
        return Term(kind)
    if kind == TERM_SUBSCRIPTION and interval is not None and TERM_INTERVAL_PATTERN.fullmatch(interval):
        return Term(kind, interval)
    return Term(TERM_FIXED)


_INFINITE_DEPTH = 1 << 30


def meta_depth(value: Any) -> int:
    if isinstance(value, list):
        nested = any(isinstance(entry, (list, JsonObject)) for entry in value)
        return _INFINITE_DEPTH if nested else 0
    if isinstance(value, JsonObject):
        deepest = max((meta_depth(value.members[name]) for name in value.names), default=0)
        return min(_INFINITE_DEPTH, 1 + deepest)
    return 0
