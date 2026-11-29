package main

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"marquekey.com/go/format"
)

func newInstanceStorage(t *testing.T, product string) (string, string) {
	t.Helper()
	seed, public, err := format.GenerateSigningKey()
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := base64.RawURLEncoding.DecodeString(public)
	jkt, _ := format.Thumbprint(raw)
	dir := t.TempDir()
	state, _ := json.Marshal(map[string]any{"v": 1, "product": product, "identity": map[string]string{"seed": seed}})
	record, _ := json.Marshal(map[string]any{"version": 1, "data": string(state)})
	write(t, filepath.Join(dir, "license.json"), string(record))
	return dir, jkt
}

func TestDevSignPrintsOnlyTheBundleAndCreatesTheRootOnce(t *testing.T) {
	h := newHarness(t)
	_, jkt := newInstanceStorage(t, "prod_dev")
	first := h.run(t, terminals{}, "", "dev", "sign", "--instance", jkt, "--features", "sso,audit", "--limit", "seats=10", "--expires", "7d")
	if first.code != 0 || !strings.HasPrefix(first.stdout, "mkb1~") || strings.Count(first.stdout, "\n") != 1 {
		t.Fatalf("exit %d: %s %s", first.code, first.stdout, first.stderr)
	}
	if !strings.Contains(first.stderr, "Created the development root") || !strings.Contains(first.stderr, "mk_pub_dev_") {
		t.Fatalf("stderr: %s", first.stderr)
	}
	info, err := os.Stat(filepath.Join(h.home, ".config", "marquekey", "dev-root.json"))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("root file: %v %v", info, err)
	}
	second := h.run(t, terminals{}, "", "dev", "sign", "--instance", jkt)
	if second.code != 0 || strings.Contains(second.stderr, "Created") {
		t.Fatalf("exit %d: %s", second.code, second.stderr)
	}
}

func TestDevSignReadsTheInstanceFromTheDataDirAndAnswersJSON(t *testing.T) {
	h := newHarness(t)
	dir, jkt := newInstanceStorage(t, "prod_app")
	run := h.run(t, terminals{}, "", "dev", "sign", "--json", "--product", "prod_app", "--data-dir", dir, "--state", "grace", "--plan", "plan_pro", "--term", "perpetual", "--meta", `{"tier":"gold"}`)
	if run.code != 0 {
		t.Fatalf("exit %d: %s", run.code, run.stdout)
	}
	result, _ := run.document(t)["result"].(map[string]any)
	key, _ := result["devPublicKey"].(string)
	if result["instance"] != jkt || result["state"] != "grace" || result["product"] != "prod_app" || result["rootCreated"] != true || !strings.HasPrefix(key, "mk_pub_dev_") {
		t.Fatalf("result: %v", result)
	}
}

func TestDevSignRejectsInvalidFlagsWithExit2(t *testing.T) {
	h := newHarness(t)
	_, jkt := newInstanceStorage(t, "prod_dev")
	for _, args := range [][]string{{"--expires", "31d"}, {"--state", "revoked"}, {"--limit", "seats"}} {
		run := h.run(t, terminals{}, "", append([]string{"dev", "sign", "--json", "--instance", jkt}, args...)...)
		if run.code != 2 || run.errorCode(t) != "invalid_flag" {
			t.Fatalf("%v: exit %d %s", args, run.code, run.stdout)
		}
	}
	missing := h.run(t, terminals{}, "", "dev", "sign", "--json", "--data-dir", t.TempDir())
	if missing.code != 1 || missing.errorCode(t) != "local_error" {
		t.Fatalf("missing storage: exit %d %s", missing.code, missing.stdout)
	}
}
