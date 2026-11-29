package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/marquekey/marquekey/apps/cli/internal/auth"
)

type fakeKeyring struct {
	values map[string]string
	fail   bool
}

func (k *fakeKeyring) Set(service, user, secret string) error {
	if k.fail {
		return os.ErrNotExist
	}
	k.values[service+"/"+user] = secret
	return nil
}

func (k *fakeKeyring) Get(service, user string) (string, error) {
	return k.values[service+"/"+user], nil
}

func (k *fakeKeyring) Delete(service, user string) error {
	delete(k.values, service+"/"+user)
	return nil
}

func problem(w http.ResponseWriter, status int, code string) {
	w.Header().Set("Content-Type", "application/problem+json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"code": code, "message": code})
}

type cliRun struct {
	code   int
	stdout string
	stderr string
}

func (r cliRun) document(t *testing.T) map[string]any {
	t.Helper()
	var document map[string]any
	lines := strings.Split(strings.TrimSpace(r.stdout), "\n")
	if err := json.Unmarshal([]byte(lines[len(lines)-1]), &document); err != nil {
		t.Fatalf("stdout is not JSON: %q (stderr %q)", r.stdout, r.stderr)
	}
	return document
}

func (r cliRun) errorCode(t *testing.T) string {
	t.Helper()
	failure, _ := r.document(t)["error"].(map[string]any)
	code, _ := failure["code"].(string)
	return code
}

type harness struct {
	home    string
	keyring *fakeKeyring
	env     map[string]string
}

func newHarness(t *testing.T) *harness {
	t.Helper()
	keyring := &fakeKeyring{values: map[string]string{}}
	previous := auth.DefaultKeyring
	auth.DefaultKeyring = keyring
	t.Cleanup(func() { auth.DefaultKeyring = previous })
	home := t.TempDir()
	return &harness{home: home, keyring: keyring, env: map[string]string{"HOME": home}}
}

func (h *harness) run(t *testing.T, tty terminals, stdin string, args ...string) cliRun {
	t.Helper()
	stdout, stderr := &bytes.Buffer{}, &bytes.Buffer{}
	tty.stdinFd = -1
	code := run(context.Background(), append([]string{"marquekey"}, args...), func(name string) string { return h.env[name] }, strings.NewReader(stdin), stdout, stderr, tty)
	return cliRun{code: code, stdout: stdout.String(), stderr: stderr.String()}
}

var interactive = terminals{stdin: true, stdout: true, stderr: true}
