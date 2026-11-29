package main

import (
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func buildVerifier(t *testing.T, name string, tags ...string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), name)
	args := append(append([]string{"build", "-o", path}, tags...), "marquekey.com/go/format/cmd/format-verify")
	if out, err := exec.Command("go", args...).CombinedOutput(); err != nil {
		t.Fatalf("go build: %v\n%s", err, out)
	}
	return path
}

func TestConformancePassesTheGoVerifierWithTheEmbeddedVectors(t *testing.T) {
	verifier, devVerifier := buildVerifier(t, "format-verify"), buildVerifier(t, "format-verify-dev", "-tags", "marquekeydev")
	h := newHarness(t)
	passed := h.run(t, terminals{}, "", "conformance", verifier, "--dev-root-command", devVerifier)
	result, _ := passed.document(t)["result"].(map[string]any)
	categories, _ := result["categories"].([]any)
	if passed.code != 0 || result["passed"] != result["total"] || result["total"].(float64) == 0 || len(categories) == 0 {
		t.Fatalf("exit %d: %s", passed.code, passed.stdout)
	}
	text := h.run(t, terminals{}, "", "conformance", "--json=false", "--categories", "valid,errors", verifier, "--dev-root-command", devVerifier)
	if text.code != 0 || !strings.HasPrefix(text.stdout, "errors       passed ") || !strings.Contains(text.stdout, "\nvalid        passed ") {
		t.Fatalf("exit %d: %s", text.code, text.stdout)
	}
}

func TestConformanceFailsWithExit12AndListsTheVectorsThatDidNotPass(t *testing.T) {
	verifier := buildVerifier(t, "format-verify")
	h := newHarness(t)
	skipped := h.run(t, terminals{}, "", "conformance", "--categories", "valid", verifier)
	failure, _ := skipped.document(t)["error"].(map[string]any)
	issues, _ := failure["issues"].([]any)
	if skipped.code != 12 || skipped.errorCode(t) != "conformance_failed" || len(issues) != 1 || !strings.Contains(skipped.stdout, `"id":"valid/dev-root","category":"valid","status":"skipped"`) {
		t.Fatalf("exit %d: %s", skipped.code, skipped.stdout)
	}
	text := h.run(t, terminals{}, "", "conformance", "--json=false", "--categories", "valid", verifier, "--dev-root-command", verifier)
	if text.code != 12 || !strings.Contains(text.stdout, "FAIL valid/dev-root\n  code: expected undefined, got \"unknown_root\"\n") || !strings.Contains(text.stderr, "1 of 27 vectors did not pass") {
		t.Fatalf("exit %d: %s %s", text.code, text.stdout, text.stderr)
	}
}

func TestConformanceRejectsUnknownCategoriesAndMissingCommands(t *testing.T) {
	h := newHarness(t)
	for _, args := range [][]string{
		{"conformance", "--categories", "valid,nope", "verifier"},
		{"conformance"},
		{"conformance", "verifier", "--dev-root-command"},
		{"conformance", "--timeout", "0s", "verifier"},
	} {
		if got := h.run(t, terminals{}, "", args...); got.code != 2 || got.errorCode(t) != "invalid_flag" {
			t.Fatalf("%v: exit %d %s", args, got.code, got.stdout)
		}
	}
}
