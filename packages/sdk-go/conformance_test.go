package marquekey_test

import (
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func build(t *testing.T, output string, args ...string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), output)
	command := exec.Command("go", append([]string{"build", "-o", path}, args...)...)
	if out, err := command.CombinedOutput(); err != nil {
		t.Fatalf("go build %v: %v\n%s", args, err, out)
	}
	return path
}

func TestTheConformanceBinaryPassesEveryVector(t *testing.T) {
	if testing.Short() {
		t.Skip("builds three binaries")
	}
	verifier := build(t, "conformance", "./cmd/conformance")
	devVerifier := build(t, "conformance-dev", "-tags", "marquekeydev", "./cmd/conformance")
	runner := build(t, "format-conformance", "marquekey.com/go/format/cmd/format-conformance")
	vectors := filepath.Join("..", "format", "vectors", "v1")
	out, err := exec.Command(runner, "--vectors", vectors, verifier, "--dev-root-command", devVerifier).CombinedOutput()
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	summary := lines[len(lines)-1]
	if err != nil || !strings.HasPrefix(summary, "passed ") || !strings.Contains(summary, "failed 0,") {
		t.Fatalf("conformance: %v\n%s", err, out)
	}
}
