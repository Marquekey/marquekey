package update

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/output"
)

type fakeChecker struct {
	tag string
	err error
}

func (f fakeChecker) Check([]byte, []byte) (string, error) {
	return f.tag, f.err
}

func release(t *testing.T, binary string, sum string) (*httptest.Server, *Latest) {
	t.Helper()
	body := fmt.Sprintf(`{"version":"1.2.0","cli":{"releases":[{"version":"1.2.0","files":{"%s/%s":{"path":"marquekey_bin","sha256":"%s"}}}]}}`, runtime.GOOS, runtime.GOARCH, sum)
	mux := http.NewServeMux()
	mux.HandleFunc("/manifest.json", func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(body)) })
	mux.HandleFunc("/manifest.json.sigstore.json", func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("{}")) })
	mux.HandleFunc("/marquekey_bin", func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(binary)) })
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	return server, &Latest{Version: "1.2.0", ManifestURL: server.URL + "/manifest.json", SignatureURL: server.URL + "/manifest.json.sigstore.json"}
}

func testApp() *app.App {
	var stdout, stderr nopWriter
	return &app.App{Name: "marquekey", Version: "1.0.0", Out: &output.Printer{Stdout: stdout, Stderr: stderr, JSON: true}}
}

type nopWriter struct{}

func (nopWriter) Write(p []byte) (int, error) { return len(p), nil }

func target(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "marquekey")
	if err := os.WriteFile(path, []byte("old"), 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestInstallReplacesTheBinaryAfterVerifying(t *testing.T) {
	sum := sha256.Sum256([]byte("new"))
	_, latest := release(t, "new", hex.EncodeToString(sum[:]))
	path := target(t)
	if _, err := install(t.Context(), testApp(), fakeChecker{tag: "1.2.0"}, latest, path); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(path); string(data) != "new" {
		t.Fatalf("the binary is %q", data)
	}
}

func TestInstallKeepsTheBinaryWhenTheSignatureFails(t *testing.T) {
	sum := sha256.Sum256([]byte("new"))
	_, latest := release(t, "new", hex.EncodeToString(sum[:]))
	path := target(t)
	if _, err := install(t.Context(), testApp(), fakeChecker{err: errors.New("not signed")}, latest, path); err == nil {
		t.Fatal("an unsigned release was installed")
	}
	if data, _ := os.ReadFile(path); string(data) != "old" {
		t.Fatalf("the binary is %q", data)
	}
}

func TestInstallKeepsTheBinaryWhenTheChecksumFails(t *testing.T) {
	_, latest := release(t, "tampered", "00")
	path := target(t)
	if _, err := install(t.Context(), testApp(), fakeChecker{tag: "1.2.0"}, latest, path); err == nil {
		t.Fatal("a binary with another checksum was installed")
	}
	if data, _ := os.ReadFile(path); string(data) != "old" {
		t.Fatalf("the binary is %q", data)
	}
}

func TestInstallKeepsTheBinaryWhenTheSignedReleaseIsAnotherOne(t *testing.T) {
	sum := sha256.Sum256([]byte("new"))
	_, latest := release(t, "new", hex.EncodeToString(sum[:]))
	path := target(t)
	if _, err := install(t.Context(), testApp(), fakeChecker{tag: "1.1.0"}, latest, path); err == nil {
		t.Fatal("a manifest signed for another release was installed")
	}
	if data, _ := os.ReadFile(path); string(data) != "old" {
		t.Fatalf("the binary is %q", data)
	}
}

func TestManager(t *testing.T) {
	cases := map[string]string{
		"/project/node_modules/@marquekey/cli-linux-x64/bin/marquekey": "npm",
		"/opt/homebrew/Cellar/marquekey/1.0.0/bin/marquekey":           "brew",
		"/usr/local/bin/marquekey":                                     "",
	}
	for executable, want := range cases {
		if got, _ := Manager(executable); got != want {
			t.Errorf("%s: got %q want %q", executable, got, want)
		}
	}
}
