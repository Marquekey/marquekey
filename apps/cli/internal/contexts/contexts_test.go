package contexts

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"

	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/output"
)

func testApp(dir string) *app.App {
	return &app.App{
		Name:   "marquekey",
		Prefix: "MARQUEKEY_",
		Dir:    dir,
		Getenv: func(name string) string { return map[string]string{"HOME": dir}[name] },
		Out:    &output.Printer{Stdout: &bytes.Buffer{}, Stderr: &bytes.Buffer{}},
	}
}

func writeContext(t *testing.T, root string, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(root, DirName), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, DirName, FileName), []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestTheProductAndModeComeFromTheFlagThenTheFileThenTheProfile(t *testing.T) {
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, ".git"), 0o755); err != nil {
		t.Fatal(err)
	}
	nested := filepath.Join(root, "services", "api")
	if err := os.MkdirAll(nested, 0o755); err != nil {
		t.Fatal(err)
	}
	writeContext(t, root, `{"version":1,"profile":"prod","product":"acme-ai","mode":"live"}`)
	a := testApp(nested)
	folder, err := Open(a)
	if err != nil || folder.Saved == nil || folder.Root != root || folder.Auth().Profile != "prod" {
		t.Fatalf("folder = %+v %v", folder, err)
	}
	resolved, err := folder.Resolve(a, "test", "other")
	if err != nil || resolved.Product != "acme-ai" || resolved.Mode != "live" || resolved.Source != SourceFile {
		t.Fatalf("file: %+v %v", resolved, err)
	}
	a.Flags.Product, a.Flags.Mode = "flag-product", "test"
	resolved, _ = folder.Resolve(a, "live", "other")
	if resolved.Product != "flag-product" || resolved.Mode != "test" || resolved.Source != SourceFlag {
		t.Fatalf("flag: %+v", resolved)
	}
}

func TestWithoutAFileTheProfileProvidesTheDefaults(t *testing.T) {
	root := t.TempDir()
	a := testApp(root)
	folder, err := Open(a)
	if err != nil || folder.Saved != nil {
		t.Fatalf("folder = %+v %v", folder, err)
	}
	resolved, err := folder.Resolve(a, "test", "acme-ai")
	if err != nil || resolved.Product != "acme-ai" || resolved.Mode != "test" {
		t.Fatalf("resolved = %+v %v", resolved, err)
	}
	resolved, _ = folder.Resolve(a, "", "")
	if resolved.Mode != "" {
		t.Fatalf("a mode nobody chose must stay empty so the server decides: %+v", resolved)
	}
}

func TestAnInvalidModeIsAFlagError(t *testing.T) {
	a := testApp(t.TempDir())
	a.Flags.Mode = "staging"
	folder, _ := Open(a)
	_, err := folder.Resolve(a, "", "")
	typed, ok := output.As[*output.Error](err)
	if !ok || typed.Code != "invalid_flag" || typed.ExitCode() != 2 {
		t.Fatalf("err = %v", err)
	}
}

func TestAnUnknownVersionOfTheFileAsksToUpdate(t *testing.T) {
	root := t.TempDir()
	writeContext(t, root, `{"version":2}`)
	_, err := Open(testApp(root))
	typed, ok := output.As[*output.Error](err)
	if !ok || typed.Code != "incompatible_cli" {
		t.Fatalf("err = %v", err)
	}
}
