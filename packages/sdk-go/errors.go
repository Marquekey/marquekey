package marquekey

import (
	"errors"
	"regexp"
	"strings"

	"marquekey.com/go/format"
)

type ErrorCode string

type Error struct {
	Code       ErrorCode
	Status     int
	Cause      string
	Message    string
	NextStep   string
	DocURL     string
	Missing    string
	UpgradeURL string
	err        error
}

func (e *Error) Error() string {
	return describe(e.Code, e.Cause)
}

func (e *Error) Unwrap() error {
	return e.err
}

type FeatureNotLicensedError struct {
	Code       ErrorCode
	Feature    Feature
	UpgradeURL string
}

func (e *FeatureNotLicensedError) Error() string {
	return describe(e.Code, e.Feature)
}

func describe(code ErrorCode, detail string) string {
	if detail == "" {
		return "marquekey: " + string(code)
	}
	return "marquekey: " + string(code) + ": " + detail
}

type catalogEntry struct {
	message  string
	nextStep string
	docURL   string
}

const (
	codeEpochConflict      ErrorCode = "epoch_conflict"
	codeActivationNotFound ErrorCode = "activation_not_found"
	verifierConfigFields             = "Product, PublicKeys, DevPublicKey or RevokedIssuers"
)

var placeholderPattern = regexp.MustCompile(`\{(\w+)\}`)

var verifierToSDK = map[format.ErrorCode]ErrorCode{
	format.ErrMalformed:               CodeInvalidDocument,
	format.ErrTooLarge:                CodeInvalidDocument,
	format.ErrUnsupportedVersion:      CodeInvalidDocument,
	format.ErrUnsupportedAlg:          CodeInvalidDocument,
	format.ErrCritPresent:             CodeInvalidDocument,
	format.ErrTypMismatch:             CodeInvalidDocument,
	format.ErrUnknownRoot:             CodeInvalidDocument,
	format.ErrBadSignature:            CodeInvalidDocument,
	format.ErrInvalidSrc:              CodeInvalidDocument,
	format.ErrIssuerCapabilityMissing: CodeInvalidDocument,
	format.ErrIssuerCeilingExceeded:   CodeInvalidDocument,
	format.ErrStaleDocument:           CodeInvalidDocument,
	format.ErrWrongAudience:           CodeUnknownProduct,
	format.ErrModeMismatch:            CodeModeMismatch,
	format.ErrInstanceMismatch:        CodeInstanceMismatch,
	format.ErrNotYetValid:             CodeNotYetValid,
	format.ErrInvalidConfig:           CodeInvalidConfig,
}

var expiredToSDK = map[format.ExpiredReason]ErrorCode{
	format.ReasonIssuerRevoked:   CodeRevokedIssuer,
	format.ReasonClockRollback:   CodeClockRollback,
	format.ReasonDocumentExpired: CodeLicenseExpired,
	format.ReasonIssuerExpired:   CodeLicenseExpired,
}

func render(text string, values map[string]string) string {
	return placeholderPattern.ReplaceAllStringFunc(text, func(placeholder string) string {
		if value, ok := values[strings.Trim(placeholder, "{}")]; ok {
			return value
		}
		return placeholder
	})
}

func sdkError(code ErrorCode, values map[string]string, status int) *Error {
	entry := errorCatalog[code]
	return &Error{
		Code:     code,
		Status:   status,
		Message:  render(entry.message, values),
		NextStep: render(entry.nextStep, values),
		DocURL:   entry.docURL,
	}
}

func invalidConfig(field string, cause error) *Error {
	result := sdkError(CodeInvalidConfig, map[string]string{"field": field}, 0)
	result.Cause, result.err = field, cause
	return result
}

func storageFailure(cause error) error {
	var known *Error
	if cause == nil || errors.As(cause, &known) {
		return cause
	}
	return invalidConfig("Storage", cause)
}

func hasCode(err error, code ErrorCode) bool {
	var known *Error
	return errors.As(err, &known) && known.Code == code
}

func asTakeoverRequired(err error) error {
	if hasCode(err, codeEpochConflict) {
		return sdkError(CodeTakeoverRequired, nil, 0)
	}
	return err
}

func documentFailure(err error) error {
	var formatErr *format.Error
	if !errors.As(err, &formatErr) {
		return err
	}
	code, ok := verifierToSDK[formatErr.Code]
	if !ok || code == CodeInvalidDocument {
		result := sdkError(CodeInvalidDocument, map[string]string{"cause": string(formatErr.Code)}, 0)
		result.Cause, result.err = string(formatErr.Code), err
		return result
	}
	result := sdkError(code, map[string]string{"field": verifierConfigFields}, 0)
	result.Cause, result.err = string(formatErr.Cause), err
	return result
}
