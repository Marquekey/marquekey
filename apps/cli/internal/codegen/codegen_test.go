package codegen

import (
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

const fixture = `{
  "v": 1,
  "product": "prod_x",
  "msv": 2,
  "features": [
    {"code": "sso", "archived": false},
    {"code": "audit", "archived": false},
    {"code": "old.report", "archived": true}
  ],
  "limits": [
    {"code": "seats", "archived": false},
    {"code": "sso.users", "archived": false}
  ],
  "metadataSchema": {
    "type": "object",
    "required": ["regions"],
    "properties": {
      "regions": {"type": "array", "items": {"type": "string", "enum": ["us", "eu"]}},
      "maxModelSize": {"type": "integer"},
      "labels": {"type": "object", "properties": {"tier": {"type": "string"}}}
    }
  }
}`

func parse(t *testing.T, text string) *Catalog {
	t.Helper()
	catalog, err := Parse([]byte(text))
	if err != nil {
		t.Fatal(err)
	}
	return catalog
}

func generate(t *testing.T, text string, lang string) string {
	t.Helper()
	out, err := Generate(parse(t, text), lang, "main")
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}

func root(t *testing.T) string {
	t.Helper()
	dir, err := filepath.Abs("../../../..")
	if err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestTypeScriptCarriesTheCatalogAndMarksArchivedEntries(t *testing.T) {
	out := generate(t, fixture, LangTS)
	for _, want := range []string{
		`export type Feature =` + "\n" + `  | "audit"` + "\n" + `  /** @deprecated archived in the catalog */` + "\n" + `  | "old.report"` + "\n" + `  | "sso";`,
		`export type LimitKey =` + "\n" + `  | "seats"` + "\n" + `  | "sso.users";`,
		`export type Metadata = { labels?: { tier?: string }; maxModelSize?: number; regions: ("us" | "eu")[] };`,
		`product: "prod_x",`,
		`msv: 2,`,
		`features: ["audit", "old.report", "sso"],`,
		`export type Catalog = { feature: Feature; limit: LimitKey; metadata: Metadata };`,
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("missing %q in:\n%s", want, out)
		}
	}
	if generate(t, fixture, LangTS) != out {
		t.Fatal("the output is not deterministic")
	}
}

func TestGoCarriesConstantsDeprecationAndAMetadataStruct(t *testing.T) {
	out := generate(t, fixture, LangGo)
	for _, want := range []string{
		`FeatureSSO = marquekey.Feature("sso")`,
		`LimitSeats = marquekey.LimitKey("seats")`,
		`LimitSSOUsers = marquekey.LimitKey("sso.users")`,
		"// Deprecated: archived in the catalog.\n\tFeatureOldReport",
		"[]string `json:\"regions\"`",
		"int64    `json:\"maxModelSize,omitempty\"`",
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("missing %q in:\n%s", want, out)
		}
	}
}

func TestAMetadataPropertyWithBackticksCannotInjectGo(t *testing.T) {
	hostile := "{\"v\":1,\"product\":\"p\",\"features\":[],\"limits\":[],\"msv\":null,\"metadataSchema\":{\"type\":\"object\",\"properties\":{\"a` };func init(){panic(0)};type Q struct{B int `b \":{\"type\":\"string\"}}}}"
	out := generate(t, hostile, LangGo)
	if strings.Count(out, "type Metadata") != 1 {
		t.Fatalf("more than one Metadata declaration:\n%s", out)
	}
	for _, decl := range mustParse(t, out).Decls {
		if fn, ok := decl.(*ast.FuncDecl); ok && fn.Name.Name == "init" {
			t.Fatalf("an init function was injected:\n%s", out)
		}
	}
}

func mustParse(t *testing.T, source string) *ast.File {
	t.Helper()
	file, err := parser.ParseFile(token.NewFileSet(), "gen.go", source, parser.AllErrors)
	if err != nil {
		t.Fatal(err)
	}
	return file
}

func TestAnEmptyCatalogStillGeneratesValidOutput(t *testing.T) {
	empty := `{"v":1,"product":"p","features":[],"limits":[],"metadataSchema":null,"msv":null}`
	if out := generate(t, empty, LangTS); !strings.Contains(out, "export type Feature = never;") || !strings.Contains(out, "export type Metadata = unknown;") {
		t.Fatalf("typescript:\n%s", out)
	}
	if out := generate(t, empty, LangGo); strings.Contains(out, "import") || !strings.Contains(out, "type Metadata = map[string]any") {
		t.Fatalf("go:\n%s", out)
	}
}

func TestAnUnknownCatalogVersionIsRejected(t *testing.T) {
	if _, err := Parse([]byte(`{"v":2}`)); err == nil {
		t.Fatal("expected an error")
	}
}

func TestTheGeneratedGoCompiles(t *testing.T) {
	dir := t.TempDir()
	sdk := filepath.Join(root(t), "packages", "sdk-go")
	files := map[string]string{
		"go.mod":           "module generated\n\ngo 1.25\n\nrequire marquekey.com/go v0.0.0\n\nreplace marquekey.com/go => " + sdk + "\n\nreplace marquekey.com/go/format => " + filepath.Join(sdk, "format") + "\n",
		"marquekey_gen.go": generate(t, fixture, LangGo),
		"main.go":          "package main\n\nfunc main() {\n\t_ = FeatureSSO\n\t_ = LimitSeats\n\tvar m Metadata\n\t_ = m.Regions\n}\n",
	}
	for name, content := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	command := exec.Command("go", "vet", "./...")
	command.Dir = dir
	command.Env = append(os.Environ(), "GOWORK=off", "GOFLAGS=-mod=mod", "GOPROXY=off")
	if out, err := command.CombinedOutput(); err != nil {
		t.Fatalf("go vet: %v\n%s", err, out)
	}
}

func typecheck(t *testing.T, usage string) (string, error) {
	t.Helper()
	top := root(t)
	tsc := filepath.Join(top, "node_modules", ".bin", "tsc")
	_, tscErr := os.Stat(tsc)
	_, nodeErr := exec.LookPath("node")
	if tscErr != nil || nodeErr != nil {
		if os.Getenv("CI") != "" {
			t.Fatal("typescript and node are needed to compile the generated TypeScript")
		}
		t.Skip("typescript or node is not installed")
	}
	dir := t.TempDir()
	sdk, err := filepath.Rel(dir, filepath.Join(top, "packages", "sdk-ts", "src", "index.ts"))
	if err != nil {
		t.Fatal(err)
	}
	config := `{"extends":"` + filepath.Join(top, "tsconfig.base.json") + `","compilerOptions":{"noEmit":true,"declaration":false,"types":["bun"],"typeRoots":["` + filepath.Join(top, "node_modules", "@types") + `"]},"files":["marquekey.gen.ts","use.ts"]}`
	files := map[string]string{
		"package.json":     `{"type":"module"}`,
		"tsconfig.json":    config,
		"marquekey.gen.ts": generate(t, fixture, LangTS),
		"use.ts":           `import { Marquekey } from "` + sdk + `";` + "\n" + `import { type Catalog, catalog } from "./marquekey.gen.ts";` + "\n" + usage,
	}
	for name, content := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	command := exec.Command(tsc, "-p", dir)
	out, err := command.CombinedOutput()
	return string(out), err
}

const loadLicense = `
const license = await Marquekey.load<Catalog>({ product: catalog.product, publicKey: "mk_pub_test_x", catalog });
`

func TestTheGeneratedTypeScriptCompilesAndRejectsATypo(t *testing.T) {
	if out, err := typecheck(t, loadLicense+`license.has("sso"); license.limit("sso.users"); license.metadata.regions.includes("us");`); err != nil {
		t.Fatalf("tsc: %v\n%s", err, out)
	}
	out, err := typecheck(t, loadLicense+`license.has("ssso");`)
	if err == nil || !strings.Contains(out, "ssso") {
		t.Fatalf("a typo must not compile: %v\n%s", err, out)
	}
	out, err = typecheck(t, loadLicense+`license.limit("seatz");`)
	if err == nil || !strings.Contains(out, "seatz") {
		t.Fatalf("a limit typo must not compile: %v\n%s", err, out)
	}
}
