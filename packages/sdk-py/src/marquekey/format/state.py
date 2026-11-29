from __future__ import annotations

import copy
from dataclasses import dataclass, field
from typing import Any

from .certificate import CertificateClaims
from .errors import (
    INVALID_CONFIG,
    REASON_CLOCK_ROLLBACK,
    REASON_DOCUMENT_EXPIRED,
    REASON_ISSUER_EXPIRED,
    REASON_ISSUER_REVOKED,
    STATUS_EXPIRED,
    STATUS_GRACE,
    STATUS_VALID,
    FormatError,
)
from .grammar import CLOCK_ROLLBACK_SECONDS, CLOCK_TOLERANCE_SECONDS, RECENT_REQS_MAX, is_id, is_slug, is_thumbprint
from .jsonparse import MAX_COUNTER, is_counter


@dataclass
class StoredRevocation:
    seq: int
    token: str


@dataclass
class State:
    max_iat: int = 0
    max_seen_now: int = 0
    revocations: dict[str, StoredRevocation] = field(default_factory=dict)
    max_iat_by_sub: dict[str, int] = field(default_factory=dict)
    max_pub_by_channel_name: dict[str, int] = field(default_factory=dict)
    recent_reqs: list[str] = field(default_factory=list)

    def clone(self) -> State:
        return copy.deepcopy(self)

    def is_valid(self) -> bool:
        if not is_counter(self.max_iat) or not is_counter(self.max_seen_now) or len(self.recent_reqs) > RECENT_REQS_MAX:
            return False
        if not is_valid_revocations(self.revocations):
            return False
        if not all(is_id(sub) and is_counter(iat) for sub, iat in self.max_iat_by_sub.items()):
            return False
        if not all(_is_channel_name(key) and is_counter(pub) for key, pub in self.max_pub_by_channel_name.items()):
            return False
        return all(is_thumbprint(fingerprint) for fingerprint in self.recent_reqs)

    def to_dict(self) -> dict[str, Any]:
        return {
            "maxIat": self.max_iat,
            "maxSeenNow": self.max_seen_now,
            "revocations": {kid: {"seq": stored.seq, "token": stored.token} for kid, stored in self.revocations.items()},
            "maxIatBySub": dict(self.max_iat_by_sub),
            "maxPubByChannelName": dict(self.max_pub_by_channel_name),
            "recentReqs": list(self.recent_reqs),
        }

    @classmethod
    def from_dict(cls, data: object) -> State:
        if not isinstance(data, dict):
            raise FormatError(INVALID_CONFIG)
        state = cls(
            max_iat=input_counter(data.get("maxIat")),
            max_seen_now=input_counter(data.get("maxSeenNow", 0)),
            revocations=decode_revocations(data.get("revocations", {})),
            max_iat_by_sub=_decode_counters(data.get("maxIatBySub")),
            max_pub_by_channel_name=_decode_counters(data.get("maxPubByChannelName", {})),
            recent_reqs=_decode_texts(data.get("recentReqs", [])),
        )
        if not state.is_valid():
            raise FormatError(INVALID_CONFIG)
        return state


def input_counter(value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return -1
    if isinstance(value, float) and not value.is_integer():
        return -1
    number = int(value)
    return number if 0 <= number <= MAX_COUNTER else -1


def _decode_counters(value: object) -> dict[str, int]:
    if not isinstance(value, dict):
        raise FormatError(INVALID_CONFIG)
    return {key: input_counter(entry) for key, entry in value.items()}


def _decode_texts(value: object) -> list[str]:
    if not isinstance(value, list) or not all(isinstance(entry, str) for entry in value):
        raise FormatError(INVALID_CONFIG)
    return list(value)


def decode_revocations(value: object) -> dict[str, StoredRevocation]:
    if not isinstance(value, dict):
        raise FormatError(INVALID_CONFIG)
    revocations: dict[str, StoredRevocation] = {}
    for kid, entry in value.items():
        if not isinstance(entry, dict) or not isinstance(entry.get("token"), str):
            raise FormatError(INVALID_CONFIG)
        revocations[kid] = StoredRevocation(seq=input_counter(entry.get("seq")), token=entry["token"])
    return revocations


def is_valid_revocations(revocations: dict[str, StoredRevocation]) -> bool:
    return all(is_thumbprint(kid) and is_counter(stored.seq) for kid, stored in revocations.items())


def _is_channel_name(key: str) -> bool:
    channel, separator, name = key.partition("/")
    return separator == "/" and is_slug(channel) and is_slug(name)


@dataclass(frozen=True)
class DatedDocument:
    iat: int
    exp: int
    grace: int = 0


@dataclass(frozen=True)
class DocumentState:
    status: str
    reason: str | None
    grace_until: int


def evaluate_document_state(document: DatedDocument, issuer: CertificateClaims, revoked: bool, state: State, now: int) -> DocumentState:
    issuer_grace_until = issuer.exp + issuer.grace
    grace_until = min(document.exp + document.grace, issuer_grace_until)
    clock_mark = max(state.max_iat, state.max_seen_now, document.iat)
    if revoked:
        return DocumentState(STATUS_EXPIRED, REASON_ISSUER_REVOKED, grace_until)
    if clock_mark > now + CLOCK_ROLLBACK_SECONDS + CLOCK_TOLERANCE_SECONDS:
        return DocumentState(STATUS_EXPIRED, REASON_CLOCK_ROLLBACK, grace_until)
    if now >= issuer_grace_until:
        return DocumentState(STATUS_EXPIRED, REASON_ISSUER_EXPIRED, grace_until)
    if now < document.exp:
        return DocumentState(STATUS_VALID, None, grace_until)
    if now < grace_until:
        return DocumentState(STATUS_GRACE, None, grace_until)
    return DocumentState(STATUS_EXPIRED, REASON_DOCUMENT_EXPIRED, grace_until)


def evaluate_bound(
    document: DatedDocument, req: str | None, issuer: CertificateClaims, revoked: bool, state: State, now: int, installed: bool
) -> tuple[DocumentState, State]:
    if req is not None and req in state.recent_reqs and not installed:
        bound = state.clone()
        bound.max_seen_now = document.iat
        bound.recent_reqs = [fingerprint for fingerprint in bound.recent_reqs if fingerprint != req]
        status = evaluate_document_state(document, issuer, revoked, bound, now)
        if status.status != STATUS_EXPIRED:
            return status, bound
    return evaluate_document_state(document, issuer, revoked, state, now), state.clone()


def is_stale(state: State, sub: str, iat: int) -> bool:
    return sub in state.max_iat_by_sub and iat < state.max_iat_by_sub[sub]


def remember(state: State, sub: str, iat: int) -> None:
    state.max_iat = max(state.max_iat, iat)
    state.max_seen_now = max(state.max_seen_now, iat)
    state.max_iat_by_sub[sub] = max(state.max_iat_by_sub.get(sub, 0), iat)


def observe(state: State, now: int, grace_until: int) -> None:
    state.max_seen_now = max(state.max_seen_now, min(now, grace_until))
