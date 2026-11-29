from __future__ import annotations

import json
import time
from collections.abc import Callable, Sequence
from typing import Any

from .format import verify as verifier
from .format.certificate import CertificateClaims
from .format.errors import (
    INSTANCE_MISMATCH,
    INVALID_CONFIG,
    MODE_MISMATCH,
    NOT_YET_VALID,
    REASON_CLOCK_ROLLBACK,
    REASON_DOCUMENT_EXPIRED,
    REASON_ISSUER_EXPIRED,
    REASON_ISSUER_REVOKED,
    STATUS_EXPIRED,
    STATUS_GRACE,
    STATUS_VALID,
    WRONG_AUDIENCE,
    FormatError,
)
from .format.leaf import LicenseClaims
from .format.state import DatedDocument, State, evaluate_document_state

STATE_VALID = STATUS_VALID
STATE_GRACE = STATUS_GRACE
STATE_EXPIRED = STATUS_EXPIRED

CODE_INVALID_DOCUMENT = "invalid_document"
CODE_UNKNOWN_PRODUCT = "unknown_product"
CODE_LICENSE_EXPIRED = "license_expired"
CODE_REVOKED_ISSUER = "revoked_issuer"
CODE_CLOCK_ROLLBACK = "clock_rollback"

_KEPT_CODES = frozenset({MODE_MISMATCH, INSTANCE_MISMATCH, NOT_YET_VALID, INVALID_CONFIG})
_EXPIRED_TO_SDK = {
    REASON_ISSUER_REVOKED: CODE_REVOKED_ISSUER,
    REASON_CLOCK_ROLLBACK: CODE_CLOCK_ROLLBACK,
    REASON_DOCUMENT_EXPIRED: CODE_LICENSE_EXPIRED,
    REASON_ISSUER_EXPIRED: CODE_LICENSE_EXPIRED,
}


class LicenseError(Exception):
    def __init__(self, code: str, cause: str | None = None) -> None:
        super().__init__(f"marquekey: {code}" if cause is None else f"marquekey: {code}: {cause}")
        self.code = code
        self.cause = cause


def _license_error(error: FormatError) -> LicenseError:
    if error.code == WRONG_AUDIENCE:
        return LicenseError(CODE_UNKNOWN_PRODUCT)
    if error.code in _KEPT_CODES:
        return LicenseError(error.code, error.cause)
    return LicenseError(CODE_INVALID_DOCUMENT, error.code)


def system_clock() -> int:
    return int(time.time())


class License:
    def __init__(self, verification: verifier.LicenseVerification, clock: Callable[[], int]) -> None:
        self._claims = verification.license
        self._certificate = verification.certificate
        self._revoked = verification.reason == REASON_ISSUER_REVOKED
        self._memory = verification.state
        self._features = tuple(verification.features)
        self._limits = dict(verification.limits)
        self._warnings = tuple(verification.warnings)
        self._grace_until = verification.grace_until
        self._clock = clock

    def _evaluate(self) -> tuple[str, str | None]:
        document = DatedDocument(iat=self._claims.iat, exp=self._claims.exp, grace=self._claims.grace)
        status = evaluate_document_state(document, self._certificate, self._revoked, self._memory, self._clock())
        return status.status, None if status.reason is None else _EXPIRED_TO_SDK[status.reason]

    @property
    def state(self) -> str:
        return self._evaluate()[0]

    @property
    def reason(self) -> str | None:
        return self._evaluate()[1]

    def is_usable(self) -> bool:
        return self.state in (STATE_VALID, STATE_GRACE)

    def has(self, feature: str) -> bool:
        return self.is_usable() and feature in self._features

    def limit(self, key: str) -> int | None:
        if not self.is_usable():
            return 0
        return self._limits.get(key)

    @property
    def features(self) -> tuple[str, ...]:
        return self._features

    @property
    def limits(self) -> dict[str, int]:
        return dict(self._limits)

    @property
    def warnings(self) -> tuple[str, ...]:
        return self._warnings

    @property
    def claims(self) -> LicenseClaims:
        return self._claims

    @property
    def certificate(self) -> CertificateClaims:
        return self._certificate

    @property
    def memory(self) -> State:
        return self._memory.clone()

    @property
    def grace_until(self) -> int:
        return self._grace_until

    def metadata(self) -> Any:
        return None if self._claims.meta is None else json.loads(self._claims.meta)


def verify_license_with(
    bundle: str,
    *,
    product: str,
    public_key: str | Sequence[str],
    dev_public_key: str | None,
    revoked_issuers: Sequence[str],
    instance: str | None,
    memory: State | None,
    installed: bool,
    from_file: bool,
    clock: Callable[[], int],
    dev_root_honored: bool,
) -> License:
    options = verifier.BundleOptions(
        product=product,
        roots=[public_key] if isinstance(public_key, str) else list(public_key),
        now=clock(),
        dev_root=dev_public_key,
        instance=instance,
        revoked_issuers=tuple(revoked_issuers),
        state=memory.clone() if memory is not None else State(),
        installed=installed,
        from_file=from_file,
    )
    try:
        verification = verifier.verify_license_bundle(bundle, options, dev_root_honored)
    except FormatError as error:
        raise _license_error(error) from None
    return License(verification, clock)


def verify_license(
    bundle: str,
    *,
    product: str,
    public_key: str | Sequence[str],
    dev_public_key: str | None = None,
    revoked_issuers: Sequence[str] = (),
    instance: str | None = None,
    memory: State | None = None,
    installed: bool = False,
    from_file: bool = False,
    clock: Callable[[], int] = system_clock,
) -> License:
    return verify_license_with(
        bundle,
        product=product,
        public_key=public_key,
        dev_public_key=dev_public_key,
        revoked_issuers=revoked_issuers,
        instance=instance,
        memory=memory,
        installed=installed,
        from_file=from_file,
        clock=clock,
        dev_root_honored=False,
    )
