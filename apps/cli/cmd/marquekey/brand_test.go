package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestBrandSignInChainModeLeavesTheRequestForTheRootApp(t *testing.T) {
	fake, h, dir := newAPI(t), newHarness(t), t.TempDir()
	h.signIn(t, fake, "mk_sk_test_good")
	request := map[string]any{"kid": "dis_01", "product": "prod_01", "mode": "test", "sub": "dbr_01", "ver": 3, "exp": 1999999999}
	fake.on("POST /v1/distribution/brands/dbr_01/sign", 409, map[string]any{
		"code": "distribution_root_signature_required", "message": "sign this brand in the root app",
		"nextStep": "Sign the request of this response in the root app and send the token back",
		"request":  request,
	})
	out := filepath.Join(dir, "brand.zip")
	run := h.run(t, terminals{}, "", "brand", "sign", "dbr_01", "--out", out, "--json")
	if run.code == 0 {
		t.Fatalf("exit 0 without a signed brand: %s", run.stdout)
	}
	saved, err := os.ReadFile(filepath.Join(dir, "dbr_01-request.json"))
	if err != nil {
		t.Fatalf("the request to sign was not saved: %v", err)
	}
	var got map[string]any
	if err := json.Unmarshal(saved, &got); err != nil || got["kid"] != "dis_01" || got["sub"] != "dbr_01" {
		t.Fatalf("saved request = %s", saved)
	}
	if !strings.Contains(run.stdout, "dbr_01-request.json") || !strings.Contains(run.stdout, "--document") {
		t.Fatalf("the error does not say where the request is and how to send the token: %s", run.stdout)
	}
}

func TestBrandSignSendsTheDocumentWithoutTheTrailingNewline(t *testing.T) {
	fake, h, dir := newAPI(t), newHarness(t), t.TempDir()
	h.signIn(t, fake, "mk_sk_test_good")
	fake.on("POST /v1/distribution/brands/dbr_01/sign", 200, map[string]any{"brandId": "dbr_01", "version": 3, "issuer": "k", "expiresAt": "2030-01-01T00:00:00Z"})
	fake.texts["GET /v1/distribution/brands/dbr_01/bundle"] = "ZIP"
	path := filepath.Join(dir, "token.jws")
	if err := os.WriteFile(path, []byte("aaa.bbb.ccc\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	run := h.run(t, terminals{}, "", "brand", "sign", "dbr_01", "--document", path, "--out", filepath.Join(dir, "b.zip"), "--json")
	if run.code != 0 {
		t.Fatalf("exit %d: %s %s", run.code, run.stdout, run.stderr)
	}
	if sent := fake.find("POST", "/v1/distribution/brands/dbr_01/sign")[0].body["document"]; sent != "aaa.bbb.ccc" {
		t.Fatalf("document sent = %q", sent)
	}
}

func TestTheGeneratedSignBrandCommandKeepsTheRequestToSignInItsJSONError(t *testing.T) {
	fake, h := newAPI(t), newHarness(t)
	h.signIn(t, fake, "mk_sk_test_good")
	fake.on("POST /v1/distribution/brands/dbr_01/sign", 409, map[string]any{
		"code": "distribution_root_signature_required", "message": "sign this brand in the root app",
		"request": map[string]any{"kid": "dis_01", "sub": "dbr_01", "ver": 3},
	})
	run := h.run(t, terminals{}, "", "api", "distribution", "sign-brand", "dbr_01", "--body", "{}", "--json")
	var envelope struct {
		Error struct {
			Code    string         `json:"code"`
			Request map[string]any `json:"request"`
		} `json:"error"`
	}
	if err := json.Unmarshal([]byte(run.stdout), &envelope); err != nil || envelope.Error.Code != "distribution_root_signature_required" || envelope.Error.Request["sub"] != "dbr_01" {
		t.Fatalf("error = %s %v", run.stdout, err)
	}
}
