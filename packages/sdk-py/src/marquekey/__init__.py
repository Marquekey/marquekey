from __future__ import annotations

from .format import FormatError, State
from .license import (
    CODE_CLOCK_ROLLBACK,
    CODE_INVALID_DOCUMENT,
    CODE_LICENSE_EXPIRED,
    CODE_REVOKED_ISSUER,
    CODE_UNKNOWN_PRODUCT,
    STATE_EXPIRED,
    STATE_GRACE,
    STATE_VALID,
    License,
    LicenseError,
    verify_license,
)

__all__ = [
    "CODE_CLOCK_ROLLBACK",
    "CODE_INVALID_DOCUMENT",
    "CODE_LICENSE_EXPIRED",
    "CODE_REVOKED_ISSUER",
    "CODE_UNKNOWN_PRODUCT",
    "STATE_EXPIRED",
    "STATE_GRACE",
    "STATE_VALID",
    "FormatError",
    "License",
    "LicenseError",
    "State",
    "verify_license",
]
