from __future__ import annotations

MALFORMED = "malformed"
TOO_LARGE = "too_large"
UNSUPPORTED_VERSION = "unsupported_version"
UNSUPPORTED_ALG = "unsupported_alg"
CRIT_PRESENT = "crit_present"
TYP_MISMATCH = "typ_mismatch"
UNKNOWN_ROOT = "unknown_root"
BAD_SIGNATURE = "bad_signature"
WRONG_AUDIENCE = "wrong_audience"
MODE_MISMATCH = "mode_mismatch"
ISSUER_CAPABILITY_MISSING = "issuer_capability_missing"
ISSUER_CEILING_EXCEEDED = "issuer_ceiling_exceeded"
INSTANCE_MISMATCH = "instance_mismatch"
NOT_YET_VALID = "not_yet_valid"
INVALID_SRC = "invalid_src"
STALE_DOCUMENT = "stale_document"
INVALID_CONFIG = "invalid_config"

CAUSE_REQUEST_MISMATCH = "request_mismatch"
CAUSE_RUNTIME_WITHOUT_MLDSA = "runtime_without_mldsa"

WARNING_CLOCK_SKEW = "clock_skew"
WARNING_DEV_ROOT_IGNORED = "dev_root_ignored"
WARNING_REVOCATION_IGNORED = "revocation_ignored"

REASON_DOCUMENT_EXPIRED = "document_expired"
REASON_ISSUER_EXPIRED = "issuer_expired"
REASON_ISSUER_REVOKED = "issuer_revoked"
REASON_CLOCK_ROLLBACK = "clock_rollback"

STATUS_VALID = "valid"
STATUS_GRACE = "grace"
STATUS_EXPIRED = "expired"


class FormatError(Exception):
    def __init__(self, code: str, cause: str | None = None) -> None:
        super().__init__(f"format: {code}" if cause is None else f"format: {code}: {cause}")
        self.code = code
        self.cause = cause
