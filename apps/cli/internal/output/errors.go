package output

import (
	"encoding/json"
	"errors"
	"fmt"
)

type Next struct {
	Command string `json:"command,omitempty"`
	Reason  string `json:"reason,omitempty"`
	URL     string `json:"url,omitempty"`
	Step    string `json:"-"`
}

type Error struct {
	Code        string          `json:"code"`
	Message     string          `json:"message"`
	Status      int             `json:"status,omitempty"`
	Path        string          `json:"path,omitempty"`
	Issues      []any           `json:"issues"`
	Suggestions []string        `json:"suggestions"`
	Candidates  []string        `json:"candidates,omitempty"`
	Next        []Next          `json:"next"`
	Docs        string          `json:"docs,omitempty"`
	RetryAfter  int             `json:"retryAfter,omitempty"`
	UpgradeURL  string          `json:"upgradeUrl,omitempty"`
	Location    string          `json:"location,omitempty"`
	Fingerprint string          `json:"fingerprint,omitempty"`
	Request     json.RawMessage `json:"request,omitempty"`
	Exit        int             `json:"-"`
}

func (e *Error) Error() string {
	return e.Message
}

func (e *Error) DocsURL() string {
	if e.Docs != "" {
		return e.Docs
	}
	return DocURL(e.Code)
}

func (e *Error) ExitCode() int {
	if e.Exit != 0 {
		return e.Exit
	}
	return ExitCodeFor(e.Code, e.Status)
}

func (e *Error) WithNext(next ...Next) *Error {
	e.Next = append(e.Next, next...)
	return e
}

func Fail(code string, format string, args ...any) *Error {
	return &Error{Code: code, Message: fmt.Sprintf(format, args...)}
}

func Internal(err error) *Error {
	if typed, ok := As[*Error](err); ok {
		return typed
	}
	return &Error{Code: "local_error", Message: err.Error()}
}

var exitCodes = map[string]int{
	string(CodeCredentialMissing):    3,
	string(CodeCredentialInvalid):    3,
	string(CodeCredentialExpired):    3,
	string(CodeCredentialRevoked):    3,
	string(CodeCLILoginDenied):       3,
	string(CodeCLILoginExpired):      3,
	string(CodeUnreachableDNS):       8,
	string(CodeUnreachableConnect):   8,
	string(CodeUnreachableTimeout):   8,
	string(CodeTLSUntrusted):         8,
	string(CodeNotAnInstance):        8,
	string(CodeIncompatibleCLI):      9,
	string(CodeIncompatibleServer):   9,
	string(CodeConfirmationRequired): 2,
	string(CodeProfileExists):        2,
	string(CodeMissingPermission):    4,
	string(CodeListenTestOnly):       2,
	string(CodeListenSessionEnded):   1,
	string(CodeProjectNotDetected):   2,
	string(CodeUncommittedChanges):   6,
	string(CodeCatalogDrift):         12,
	string(CodeConformanceFailed):    12,
	string(CodeInvalidFlag):          2,
	string(CodeInterrupted):          130,

	string(CodeReauthRequired):             3,
	string(CodePanelSessionRequired):       3,
	string(CodeConfirmationExpired):        6,
	string(CodeConfirmationMismatch):       2,
	string(CodeDeclined):                   6,
	string(CodeHumanConfirmationRequired):  2,
	string(CodeInvalidArguments):           2,
	string(CodeLiveWritesDisabled):         4,
	string(CodeNotFound):                   5,
	string(CodeOperationNotAvailableInMcp): 2,
	string(CodeServerRestartRequired):      9,
}

const docsBase = "https://docs.marquekey.com/errors/"

var inCatalog = func() map[string]bool {
	found := map[string]bool{}
	for _, code := range Catalog {
		found[string(code)] = true
	}
	return found
}()

func DocURL(code string) string {
	if !inCatalog[code] {
		return ""
	}
	return docsBase + code
}

func ExitCodeFor(code string, status int) int {
	if exit, ok := exitCodes[code]; ok {
		return exit
	}
	switch {
	case status == 401:
		return 3
	case status == 403:
		return 4
	case status == 404:
		return 5
	case status == 409:
		return 6
	case status == 400 || status == 413 || status == 422:
		return 7
	}
	return 1
}

type ExitStatus struct {
	Code int
}

func (e ExitStatus) Error() string {
	return fmt.Sprintf("exit status %d", e.Code)
}

func As[T error](err error) (T, bool) {
	var target T
	ok := errors.As(err, &target)
	return target, ok
}
