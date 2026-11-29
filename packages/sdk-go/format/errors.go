package format

import "strconv"

type ErrorCode string

const (
	ErrMalformed               ErrorCode = "malformed"
	ErrTooLarge                ErrorCode = "too_large"
	ErrUnsupportedVersion      ErrorCode = "unsupported_version"
	ErrUnsupportedAlg          ErrorCode = "unsupported_alg"
	ErrCritPresent             ErrorCode = "crit_present"
	ErrTypMismatch             ErrorCode = "typ_mismatch"
	ErrUnknownRoot             ErrorCode = "unknown_root"
	ErrBadSignature            ErrorCode = "bad_signature"
	ErrWrongAudience           ErrorCode = "wrong_audience"
	ErrModeMismatch            ErrorCode = "mode_mismatch"
	ErrIssuerCapabilityMissing ErrorCode = "issuer_capability_missing"
	ErrIssuerCeilingExceeded   ErrorCode = "issuer_ceiling_exceeded"
	ErrInstanceMismatch        ErrorCode = "instance_mismatch"
	ErrNotYetValid             ErrorCode = "not_yet_valid"
	ErrInvalidSrc              ErrorCode = "invalid_src"
	ErrStaleDocument           ErrorCode = "stale_document"
	ErrInvalidConfig           ErrorCode = "invalid_config"

	ErrExpiredRequest  ErrorCode = "expired_request"
	ErrReplayedRequest ErrorCode = "replayed_request"
	ErrEpochConflict   ErrorCode = "epoch_conflict"
	ErrClockSkew       ErrorCode = "clock_skew"
)

var verifierErrors = []ErrorCode{
	ErrMalformed,
	ErrTooLarge,
	ErrUnsupportedVersion,
	ErrUnsupportedAlg,
	ErrCritPresent,
	ErrTypMismatch,
	ErrUnknownRoot,
	ErrBadSignature,
	ErrWrongAudience,
	ErrModeMismatch,
	ErrIssuerCapabilityMissing,
	ErrIssuerCeilingExceeded,
	ErrInstanceMismatch,
	ErrNotYetValid,
	ErrInvalidSrc,
	ErrStaleDocument,
	ErrInvalidConfig,
}

var requestErrors = []ErrorCode{ErrExpiredRequest, ErrReplayedRequest, ErrEpochConflict, ErrClockSkew}

type Cause string

const CauseRequestMismatch Cause = "request_mismatch"

type Warning string

const (
	WarningClockSkew         Warning = "clock_skew"
	WarningDevRootIgnored    Warning = "dev_root_ignored"
	WarningRevocationIgnored Warning = "revocation_ignored"
)

var verifierWarnings = []Warning{WarningClockSkew, WarningDevRootIgnored, WarningRevocationIgnored}

type ExpiredReason string

const (
	ReasonDocumentExpired ExpiredReason = "document_expired"
	ReasonIssuerExpired   ExpiredReason = "issuer_expired"
	ReasonIssuerRevoked   ExpiredReason = "issuer_revoked"
	ReasonClockRollback   ExpiredReason = "clock_rollback"
)

var expiredReasons = []ExpiredReason{ReasonDocumentExpired, ReasonIssuerExpired, ReasonIssuerRevoked, ReasonClockRollback}

type Status string

const (
	StatusValid   Status = "valid"
	StatusGrace   Status = "grace"
	StatusExpired Status = "expired"
)

type Error struct {
	Code      ErrorCode
	Cause     Cause
	Timestamp int64
}

func (e *Error) Error() string {
	text := "format: " + string(e.Code)
	if e.Cause != "" {
		text += ": " + string(e.Cause)
	}
	if e.Code == ErrClockSkew {
		text += ": timestamp " + strconv.FormatInt(e.Timestamp, 10)
	}
	return text
}

func fail(code ErrorCode) error {
	return &Error{Code: code}
}
