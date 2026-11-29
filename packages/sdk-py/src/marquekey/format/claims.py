from __future__ import annotations

import re
from collections.abc import Callable
from typing import Any

from .errors import MALFORMED, TOO_LARGE, FormatError
from .grammar import (
    ANY_FEATURE,
    CLOCK_TOLERANCE_SECONDS,
    FEATURE_PATTERN,
    ID_PATTERN,
    ISSUER_ID_PATTERN,
    LIMIT_FEATURES,
    LIMIT_KEY_BYTES,
    LIMIT_LIMITS,
    PRINTABLE_PATTERN,
    SLUG_PATTERN,
    THUMBPRINT_PATTERN,
    is_mode,
    utf8_length,
)
from .jsonparse import JsonObject, counter_of


def read_object(value: Any) -> JsonObject:
    if isinstance(value, JsonObject):
        return value
    raise FormatError(MALFORMED)


def read_string(value: Any, max_bytes: int) -> str:
    if not isinstance(value, str):
        raise FormatError(MALFORMED)
    if utf8_length(value) > max_bytes:
        raise FormatError(TOO_LARGE)
    return value


def read_printable(value: Any, max_bytes: int) -> str:
    text = read_string(value, max_bytes)
    if PRINTABLE_PATTERN.fullmatch(text) is None:
        raise FormatError(MALFORMED)
    return text


def _read_key(value: Any, pattern: re.Pattern[str]) -> str:
    text = read_string(value, LIMIT_KEY_BYTES)
    if pattern.fullmatch(text) is None:
        raise FormatError(MALFORMED)
    return text


def read_id(value: Any) -> str:
    return _read_key(value, ID_PATTERN)


def read_issuer_id(value: Any) -> str:
    return _read_key(value, ISSUER_ID_PATTERN)


def read_feature(value: Any) -> str:
    return _read_key(value, FEATURE_PATTERN)


def _read_shape(value: Any, pattern: re.Pattern[str]) -> str:
    if not isinstance(value, str) or pattern.fullmatch(value) is None:
        raise FormatError(MALFORMED)
    return value


def read_thumbprint(value: Any) -> str:
    return _read_shape(value, THUMBPRINT_PATTERN)


def read_slug(value: Any) -> str:
    return _read_shape(value, SLUG_PATTERN)


def read_integer(value: Any) -> int:
    counter = counter_of(value)
    if counter is None:
        raise FormatError(MALFORMED)
    return counter


def read_mode(value: Any) -> str:
    if isinstance(value, str) and is_mode(value):
        return value
    raise FormatError(MALFORMED)


def read_unique_list(value: Any, max_entries: int, read_entry: Callable[[Any], str]) -> list[str]:
    if not isinstance(value, list):
        raise FormatError(MALFORMED)
    if len(value) > max_entries:
        raise FormatError(TOO_LARGE)
    entries = [read_entry(entry) for entry in value]
    if len(set(entries)) != len(entries):
        raise FormatError(MALFORMED)
    return entries


def _read_ceiling_feature(entry: Any) -> str:
    if entry == ANY_FEATURE:
        return ANY_FEATURE
    return read_feature(entry)


def read_ceiling_features(value: Any) -> list[str]:
    features = read_unique_list(value, LIMIT_FEATURES, _read_ceiling_feature)
    if ANY_FEATURE in features and len(features) != 1:
        raise FormatError(MALFORMED)
    return features


def read_limits(value: Any) -> dict[str, int]:
    source = read_object(value)
    if len(source.names) > LIMIT_LIMITS:
        raise FormatError(TOO_LARGE)
    limits: dict[str, int] = {}
    for name in source.names:
        counter = counter_of(source.members[name])
        if counter is None or FEATURE_PATTERN.fullmatch(name) is None:
            raise FormatError(MALFORMED)
        limits[name] = counter
    if any(utf8_length(name) > LIMIT_KEY_BYTES for name in limits):
        raise FormatError(TOO_LARGE)
    return limits


def read_dates(payload: JsonObject) -> tuple[int, int, int]:
    iat = read_integer(payload.claim("iat"))
    nbf = read_integer(payload.claim("nbf"))
    exp = read_integer(payload.claim("exp"))
    if iat > exp or nbf > exp:
        raise FormatError(MALFORMED)
    return iat, nbf, exp


def is_future_iat(iat: int, now: int) -> bool:
    return iat > now + CLOCK_TOLERANCE_SECONDS
