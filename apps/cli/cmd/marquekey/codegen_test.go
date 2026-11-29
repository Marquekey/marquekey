package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const catalogFile = `{"v":1,"product":"prod_x","msv":1,"features":[{"code":"sso","archived":false}],"limits":[{"code":"seats","archived":false}],"metadataSchema":{"type":"object","properties":{"tier":{"type":"string"}}}}`

func write(t *testing.T, path string, content string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestCodegenWritesAndCheckPassesWhileTheFileIsUpToDate(t *testing.T) {
	h, dir := newHarness(t), t.TempDir()
	from, out := filepath.Join(dir, "marquekey.catalog.json"), filepath.Join(dir, "src", "marquekey.gen.ts")
	write(t, from, catalogFile)
	written := h.run(t, terminals{}, "", "codegen", "--from", from, "--out", out)
	if written.code != 0 {
		t.Fatalf("exit %d: %s", written.code, written.stdout)
	}
	data, err := os.ReadFile(out)
	if err != nil || !strings.Contains(string(data), `export type Feature =`+"\n"+`  | "sso";`) {
		t.Fatalf("output: %v %s", err, data)
	}
	checked := h.run(t, terminals{}, "", "codegen", "--check", "--from", from, "--out", out)
	if checked.code != 0 || checked.document(t)["ok"] != true {
		t.Fatalf("exit %d: %s", checked.code, checked.stdout)
	}
}

func TestCheckFailsWithCatalogDriftWhenTheCatalogChangedOrTheFileIsMissing(t *testing.T) {
	h, dir := newHarness(t), t.TempDir()
	from, out := filepath.Join(dir, "marquekey.catalog.json"), filepath.Join(dir, "marquekey_gen.go")
	write(t, from, catalogFile)
	missing := h.run(t, terminals{}, "", "codegen", "--lang", "go", "--check", "--from", from, "--out", out)
	if missing.code != 12 || missing.errorCode(t) != "catalog_drift" {
		t.Fatalf("exit %d: %s", missing.code, missing.stdout)
	}
	if h.run(t, terminals{}, "", "codegen", "--lang", "go", "--from", from, "--out", out).code != 0 {
		t.Fatal("generate failed")
	}
	write(t, from, strings.Replace(catalogFile, `"code":"sso"`, `"code":"audit"`, 1))
	changed := h.run(t, terminals{}, "", "codegen", "--lang", "go", "--check", "--from", from, "--out", out)
	if changed.code != 12 || changed.errorCode(t) != "catalog_drift" || !strings.Contains(changed.stdout, "FeatureAudit") {
		t.Fatalf("exit %d: %s", changed.code, changed.stdout)
	}
}

func TestCodegenReadsTheCatalogFromTheAPIWithTheProductOfTheContext(t *testing.T) {
	fake, h, dir := newInstance(t), newHarness(t), t.TempDir()
	fake.routes = map[string]any{"/v1/products/prod_1/catalog": map[string]any{
		"v": 1, "product": "acme", "features": []any{map[string]any{"code": "sso", "archived": false}}, "limits": []any{}, "metadataSchema": nil, "msv": nil,
	}}
	if login := h.run(t, terminals{}, "mk_sk_test_good", "auth", "login", "--url", fake.server.URL, "--token-stdin"); login.code != 0 {
		t.Fatalf("login: %s", login.stdout)
	}
	out := filepath.Join(dir, "gen.ts")
	noProduct := h.run(t, terminals{}, "", "codegen", "--out", out)
	if noProduct.code != 2 {
		t.Fatalf("exit %d: %s", noProduct.code, noProduct.stdout)
	}
	generated := h.run(t, terminals{}, "", "codegen", "--product", "prod_1", "--out", out)
	data, _ := os.ReadFile(out)
	if generated.code != 0 || !strings.Contains(string(data), `product: "acme"`) {
		t.Fatalf("exit %d: %s %s", generated.code, generated.stdout, data)
	}
}
