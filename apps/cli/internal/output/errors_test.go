package output

import (
	"errors"
	"strings"
	"testing"
)

func TestExitCodesFollowTheCodeAndThenTheStatus(t *testing.T) {
	cases := []struct {
		code   string
		status int
		want   int
	}{
		{"api_error", 500, 1},
		{"rate_limited", 429, 1},
		{"confirmation_required", 0, 2},
		{"credential_revoked", 401, 3},
		{"missing_permission", 403, 4},
		{"not_found", 404, 5},
		{"conflict", 409, 6},
		{"uncommitted_changes", 0, 6},
		{"invalid_request", 422, 7},
		{"tls_untrusted", 0, 8},
		{"incompatible_server", 0, 9},
		{"catalog_drift", 0, 12},
		{"conformance_failed", 0, 12},
		{"interrupted", 0, 130},
		{"some_new_code", 401, 3},
		{"some_new_code", 403, 4},
		{"some_new_code", 404, 5},
		{"some_new_code", 409, 6},
		{"some_new_code", 400, 7},
		{"some_new_code", 413, 7},
		{"some_new_code", 422, 7},
		{"some_new_code", 500, 1},
		{"some_new_code", 0, 1},
	}
	for _, c := range cases {
		if got := ExitCodeFor(c.code, c.status); got != c.want {
			t.Errorf("ExitCodeFor(%q, %d) = %d, want %d", c.code, c.status, got, c.want)
		}
	}
}

func TestAnExplicitExitWinsOverTheTable(t *testing.T) {
	err := &Error{Code: "api_error", Exit: 7}
	if err.ExitCode() != 7 {
		t.Fatalf("exit = %d", err.ExitCode())
	}
}

func TestAnUnexpectedErrorIsALocalErrorNotAServerRejection(t *testing.T) {
	err := Internal(errors.New("disk full"))
	if err.Code != "local_error" {
		t.Fatalf("code = %q, want local_error", err.Code)
	}
	if err.ExitCode() != 1 {
		t.Fatalf("exit = %d, want 1", err.ExitCode())
	}
}

func TestALocalErrorCarriesTheDocsPageOfItsCode(t *testing.T) {
	if got := (&Error{Code: "credential_missing"}).DocsURL(); got != "https://docs.marquekey.com/errors/credential_missing" {
		t.Fatalf("docs = %q", got)
	}
	if got := (&Error{Code: "license_suspended"}).DocsURL(); got != "" {
		t.Fatalf("an API code got %q", got)
	}
	if got := (&Error{Code: "x", Docs: "https://example.com/e"}).DocsURL(); got != "https://example.com/e" {
		t.Fatalf("docs = %q", got)
	}
}

func TestControlCharactersAreReplacedExceptTab(t *testing.T) {
	if got := Printable("a\x1b]52;c;Zg==\x07\tb\u009bc"); strings.ContainsAny(got, "\x1b\x07\u009b") || !strings.Contains(got, "\t") {
		t.Fatalf("printable = %q", got)
	}
}
