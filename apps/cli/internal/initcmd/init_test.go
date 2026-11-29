package initcmd

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	gofmt "go/format"

	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/contexts"
	"github.com/marquekey/marquekey/apps/cli/internal/output"
)

const fixturesDir = "../../test/fixtures/init"

type harness struct {
	app    *app.App
	stdout *bytes.Buffer
	stderr *bytes.Buffer
	config string
	dir    string
}

func copyTree(t *testing.T, from string, to string) {
	t.Helper()
	err := filepath.WalkDir(from, func(path string, entry os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		relative, _ := filepath.Rel(from, path)
		target := filepath.Join(to, relative)
		if entry.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		return os.WriteFile(target, data, 0o644)
	})
	if err != nil {
		t.Fatal(err)
	}
}

func newHarness(t *testing.T, fixture string, env map[string]string) *harness {
	t.Helper()
	root := t.TempDir()
	dir := filepath.Join(root, "project")
	if fixture == "" {
		_ = os.MkdirAll(dir, 0o755)
	} else {
		copyTree(t, filepath.Join(fixturesDir, fixture), dir)
	}
	config := filepath.Join(root, "config")
	values := map[string]string{"XDG_CONFIG_HOME": config, "XDG_CACHE_HOME": filepath.Join(root, "cache"), "HOME": root}
	for key, value := range env {
		values[key] = value
	}
	stdout, stderr := &bytes.Buffer{}, &bytes.Buffer{}
	a := &app.App{
		Name: "marquekey", Prefix: "MARQUEKEY_", Version: "0.0.0-test", Dir: dir,
		Stdin: strings.NewReader(""), Stdout: stdout, Stderr: stderr, StdinFd: -1,
		Getenv: func(name string) string { return values[name] }, Now: time.Now,
		Out: &output.Printer{Stdout: stdout, Stderr: stderr},
	}
	a.Flags.JSON, a.Flags.JSONSet = true, true
	a.SetOutputKind(output.KindDocument)
	return &harness{app: a, stdout: stdout, stderr: stderr, config: config, dir: dir}
}

func (h *harness) interactive(answers string) {
	h.app.Stdin = strings.NewReader(answers)
	h.app.StdinTTY, h.app.StderrTTY = true, true
	h.app.Flags.JSON, h.app.Flags.JSONSet = false, true
	h.app.SetOutputKind(output.KindDocument)
}

func (h *harness) run(args ...string) (*Result, error) {
	h.stdout.Reset()
	h.stderr.Reset()
	h.app.Out = &output.Printer{Stdout: h.stdout, Stderr: h.stderr}
	h.app.SetOutputKind(output.KindDocument)
	cmd := Command(h.app)
	cmd.SetArgs(args)
	cmd.SetOut(h.stdout)
	cmd.SetErr(h.stderr)
	cmd.SilenceErrors, cmd.SilenceUsage = true, true
	err := cmd.Execute()
	if err != nil {
		return nil, err
	}
	var document struct {
		Result Result `json:"result"`
	}
	if h.app.Out.JSON {
		if parseErr := json.Unmarshal(h.stdout.Bytes(), &document); parseErr != nil {
			return nil, parseErr
		}
	}
	return &document.Result, nil
}

func (h *harness) must(t *testing.T, args ...string) *Result {
	t.Helper()
	result, err := h.run(args...)
	if err != nil {
		t.Fatalf("%v\n%s", err, h.stderr.String())
	}
	return result
}

func (h *harness) read(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(h.dir, path))
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func (h *harness) addDependency(t *testing.T) {
	t.Helper()
	if h.exists("package.json") {
		source := h.read(t, "package.json")
		pkg := newOrdered()
		if err := json.Unmarshal([]byte(source), pkg); err != nil {
			t.Fatal(err)
		}
		dependencies := pkg.object("dependencies")
		dependencies.set(sdkPackage, "*")
		pkg.set("dependencies", dependencies)
		if err := os.WriteFile(filepath.Join(h.dir, "package.json"), []byte(pkg.render("  ", true)), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	mod := h.read(t, "go.mod")
	if !strings.Contains(mod, goModulePath+" ") {
		mod += "\nrequire " + goModulePath + " v0.0.0\n"
	}
	if err := os.WriteFile(filepath.Join(h.dir, "go.mod"), []byte(mod), 0o644); err != nil {
		t.Fatal(err)
	}
}

func (h *harness) exists(path string) bool {
	return exists(filepath.Join(h.dir, path))
}

func stubRunner(t *testing.T) *[][]string {
	t.Helper()
	calls := [][]string{}
	previous := Runner
	Runner = func(_ string, command []string, _ *os.File, _ *os.File) error {
		calls = append(calls, command)
		return nil
	}
	t.Cleanup(func() { Runner = previous })
	return &calls
}

func TestDetectsEveryRowOfTheTable(t *testing.T) {
	cases := []struct {
		fixture   string
		candidate Candidate
		manager   string
		target    string
		bundler   bool
	}{
		{"hono-bun", Candidate{LangTS, KindServer, "hono"}, "bun", TargetSource, false},
		{"express-tsc", Candidate{LangTS, KindServer, "express"}, "npm", TargetDist, false},
		{"next", Candidate{LangTS, KindServer, "next"}, "npm", TargetSource, true},
		{"react-vite", Candidate{LangTS, KindReact, "vite"}, "npm", TargetSource, true},
		{"electron", Candidate{LangTS, KindDesktop, "electron"}, "npm", TargetSource, false},
		{"cli-bin", Candidate{LangTS, KindCLI, ""}, "npm", TargetSource, false},
		{"go-server", Candidate{LangGo, KindServer, "net/http"}, "", "", false},
		{"go-cli", Candidate{LangGo, KindCLI, ""}, "", "", false},
		{"go-cobra", Candidate{LangGo, KindCLI, "cobra"}, "", "", false},
	}
	for _, c := range cases {
		t.Run(c.fixture, func(t *testing.T) {
			h := newHarness(t, c.fixture, nil)
			project, err := detect(h.app, h.dir, options{})
			if err != nil {
				t.Fatal(err)
			}
			if project.Candidate != c.candidate || project.Manager != c.manager || project.Target != c.target || project.Bundler != c.bundler {
				t.Fatalf("got %+v manager=%s target=%s bundler=%v", project.Candidate, project.Manager, project.Target, project.Bundler)
			}
		})
	}
}

func TestDetectionAsksOrFailsWhenNothingOrSeveralMatch(t *testing.T) {
	h := newHarness(t, "", nil)
	if _, err := h.run("--yes"); err == nil || !strings.Contains(err.Error(), "no package.json or go.mod") {
		t.Fatalf("empty folder: %v", err)
	}
	both := newHarness(t, "go-server", nil)
	copyTree(t, filepath.Join(fixturesDir, "hono-bun"), both.dir)
	_, err := both.run("--yes", "--no-install")
	typed, ok := output.As[*output.Error](err)
	if !ok || typed.Code != "project_not_detected" {
		t.Fatalf("ambiguous without a terminal: %v", err)
	}
	forced := both.must(t, "--yes", "--no-install", "--lang", "go")
	if forced.Lang != LangGo || !both.exists("license.go") || both.exists("src/license.ts") {
		t.Fatalf("--lang go: %+v", forced)
	}
	kind := newHarness(t, "go-server", nil)
	if result := kind.must(t, "--dry-run", "--kind", "cli"); result.Kind != KindCLI {
		t.Fatalf("--kind: %+v", result)
	}
}

func TestInitWiresEveryFixtureIdempotentlyWithoutEnvFilesOrDevRootInTheProject(t *testing.T) {
	for _, fixture := range []string{"hono-bun", "express-tsc", "next", "react-vite", "electron", "cli-bin", "go-server", "go-cli", "go-cobra"} {
		t.Run(fixture, func(t *testing.T) {
			h := newHarness(t, fixture, nil)
			envBefore := "SECRET=1\n"
			if err := os.WriteFile(filepath.Join(h.dir, ".env"), []byte(envBefore), 0o644); err != nil {
				t.Fatal(err)
			}
			first := h.must(t, "--yes", "--no-install")
			if len(first.Changes) == 0 || first.Source != "dev" {
				t.Fatalf("first run: %+v", first)
			}
			if h.read(t, ".env") != envBefore {
				t.Fatal("init touched the environment file")
			}
			h.addDependency(t)
			second := h.must(t, "--yes", "--no-install")
			if len(second.Changes) != 0 || second.Install != nil {
				t.Fatalf("second run changed %d files, install %v", len(second.Changes), second.Install)
			}
			_ = filepath.WalkDir(h.dir, func(path string, entry os.DirEntry, _ error) error {
				if entry.Name() == "dev-root.json" {
					t.Fatalf("dev-root.json inside the project: %s", path)
				}
				if isEnvFile(path) && entry.Name() != ".env" {
					t.Fatalf("env file written: %s", path)
				}
				return nil
			})
			if !exists(filepath.Join(h.config, "marquekey", "dev-root.json")) {
				t.Fatal("the development root should live in the user config directory")
			}
			if !strings.Contains(h.read(t, ".gitignore"), ".marquekey/*") {
				t.Fatal("missing .gitignore entry")
			}
		})
	}
}

func TestTypeScriptWiringFollowsTheBuildTarget(t *testing.T) {
	for _, c := range []struct {
		fixture, dev, nodev string
		development         bool
	}{
		{"hono-bun", "./src/license.dev.ts", "./src/license.nodev.ts", false},
		{"express-tsc", "./dist/license.dev.js", "./dist/license.nodev.js", false},
		{"react-vite", "./src/license.dev.ts", "./src/license.nodev.ts", true},
	} {
		t.Run(c.fixture, func(t *testing.T) {
			h := newHarness(t, c.fixture, nil)
			h.must(t, "--yes", "--no-install")
			pkg := newOrdered()
			if err := json.Unmarshal([]byte(h.read(t, "package.json")), pkg); err != nil {
				t.Fatal(err)
			}
			entry := pkg.object("imports").object(importName)
			var dev, nodev, development string
			_ = json.Unmarshal(entry.values[devCondition], &dev)
			_ = json.Unmarshal(entry.values["default"], &nodev)
			_ = json.Unmarshal(entry.values["development"], &development)
			if dev != c.dev || nodev != c.nodev || (development != "") != c.development {
				t.Fatalf("imports: %s %s %q", dev, nodev, development)
			}
			if entry.keys[len(entry.keys)-1] != "default" {
				t.Fatalf("default must be the last condition: %v", entry.keys)
			}
			license := h.read(t, "src/license.ts")
			if !strings.Contains(license, `from "#marquekey-dev"`) || !strings.Contains(license, `publicKey: "",`) || strings.Contains(license, "process.env") || strings.Contains(license, "mk_pub_") {
				t.Fatalf("license.ts:\n%s", license)
			}
			if !strings.Contains(h.read(t, "src/license.dev.ts"), "mk_pub_dev_") || strings.Contains(h.read(t, "src/license.nodev.ts"), "mk_pub_dev_") {
				t.Fatal("the development key belongs only in license.dev.ts")
			}
		})
	}
}

func TestDevScriptGetsTheConditionOnlyWithoutABundler(t *testing.T) {
	cases := map[string]string{
		"bun --watch src/index.ts": "bun --conditions=marquekey-dev-root --watch src/index.ts",
		"node --watch dist/x.js":   "node --conditions=marquekey-dev-root --watch dist/x.js",
		"tsx watch src/x.ts":       "tsx --conditions=marquekey-dev-root watch src/x.ts",
	}
	for before, want := range cases {
		if got, changed := withCondition(before); !changed || got != want {
			t.Fatalf("%q -> %q", before, got)
		}
	}
	if _, changed := withCondition("bun --conditions=marquekey-dev-root x.ts"); changed {
		t.Fatal("the condition must not be added twice")
	}
	if _, changed := withCondition("vite"); changed {
		t.Fatal("vite is a bundler")
	}
	h := newHarness(t, "react-vite", nil)
	h.must(t, "--yes", "--no-install")
	if strings.Contains(h.read(t, "package.json"), "--conditions") {
		t.Fatal("a bundler project must not get a conditions flag")
	}
	cli := newHarness(t, "cli-bin", nil)
	result := cli.must(t, "--yes", "--no-install")
	if strings.Contains(cli.read(t, "package.json"), `"dev"`) || len(cli.app.Out.Warnings) == 0 || result.Product != "prod_dev" {
		t.Fatalf("a runtime-less project must not get a guessed dev script: %v", cli.app.Out.Warnings)
	}
}

func TestGoFilesCarryTheBuildTagAndAreFormatted(t *testing.T) {
	h := newHarness(t, "go-server", nil)
	h.must(t, "--yes", "--no-install")
	dev, nodev := h.read(t, "license_dev.go"), h.read(t, "license_nodev.go")
	if !strings.HasPrefix(dev, "//go:build marquekeydev\n\npackage main") || !strings.Contains(dev, `const devPublicKey = "mk_pub_dev_`) {
		t.Fatalf("license_dev.go:\n%s", dev)
	}
	if !strings.HasPrefix(nodev, "//go:build !marquekeydev\n\npackage main") || !strings.Contains(nodev, `const devPublicKey = ""`) {
		t.Fatalf("license_nodev.go:\n%s", nodev)
	}
	for _, name := range []string{"license.go", "license_dev.go", "license_nodev.go"} {
		source := h.read(t, name)
		formatted, err := gofmt.Source([]byte(source))
		if err != nil || string(formatted) != source {
			t.Fatalf("%s is not gofmt clean: %v", name, err)
		}
	}
	if license := h.read(t, "license.go"); strings.Contains(license, "mk_pub_") || !strings.Contains(license, `marquekeyPublicKey = ""`) {
		t.Fatalf("without a session license.go holds an empty public key and never the development one:\n%s", license)
	}
}

func TestGoCommandDirectoryIsTheMainPackage(t *testing.T) {
	h := newHarness(t, "go-cli", nil)
	if err := os.Remove(filepath.Join(h.dir, "main.go")); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(h.dir, "cmd", "tool"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(h.dir, "cmd", "tool", "main.go"), []byte("package main\n\nfunc main() {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	h.must(t, "--yes", "--no-install")
	if !h.exists("cmd/tool/license.go") || !h.exists("cmd/tool/license_dev.go") {
		t.Fatal("license files belong next to main.go")
	}
}

func TestGateIsInsertedInHonoAndExpressAndSkippedWhenThereIsNoApp(t *testing.T) {
	hono := newHarness(t, "hono-bun", nil)
	hono.must(t, "--yes", "--no-install")
	source := hono.read(t, "src/index.ts")
	if !strings.Contains(source, `import { requireFeature } from "@marquekey/sdk/hono";`) || !strings.Contains(source, `app.use("/pro/*", requireFeature("sso", { license }));`) || !strings.Contains(source, `from "./license"`) {
		t.Fatalf("hono:\n%s", source)
	}
	express := newHarness(t, "express-tsc", nil)
	express.must(t, "--yes", "--no-install")
	if !strings.Contains(express.read(t, "src/index.ts"), `from "./license.js"`) {
		t.Fatalf("tsc projects import the compiled extension:\n%s", express.read(t, "src/index.ts"))
	}
	lost := newHarness(t, "hono-bun", nil)
	if err := os.WriteFile(filepath.Join(lost.dir, "src", "index.ts"), []byte("export const x = 1;\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	lost.must(t, "--yes", "--no-install")
	if lost.read(t, "src/index.ts") != "export const x = 1;\n" || !strings.Contains(lost.read(t, "src/license.ts"), "// Example gate") {
		t.Fatal("without an app init leaves the gate as a commented example")
	}
}

func TestDryRunWritesNothingAndShowsUnifiedDiffs(t *testing.T) {
	h := newHarness(t, "hono-bun", nil)
	h.interactive("y\nn\n")
	result, err := h.run("--dry-run")
	if err != nil {
		t.Fatal(err)
	}
	if result != nil && len(result.Changes) != 0 && result.Changes[0].Applied {
		t.Fatal("dry run applied a change")
	}
	text := h.stdout.String()
	for _, want := range []string{"--- a/package.json", "+++ b/package.json", "@@ ", "--- /dev/null", "+++ b/src/license.ts", "-    \"dev\": \"bun --watch src/index.ts\"", "+    \"dev\": \"bun --conditions=marquekey-dev-root --watch src/index.ts\""} {
		if !strings.Contains(text, want) {
			t.Fatalf("missing %q in\n%s", want, text)
		}
	}
	if h.exists("src/license.ts") {
		t.Fatal("dry run wrote a file")
	}
}

func TestInteractiveChoicesApplyAllByFileOrCancel(t *testing.T) {
	calls := stubRunner(t)
	cancel := newHarness(t, "hono-bun", nil)
	cancel.interactive("y\nn\nc\n")
	_, err := cancel.run()
	typed, ok := output.As[*output.Error](err)
	if !ok || typed.Code != "canceled" || cancel.exists("src/license.ts") {
		t.Fatalf("cancel: %v", err)
	}
	byFile := newHarness(t, "hono-bun", nil)
	byFile.interactive("y\nn\nf\nn\ny\ny\ny\nn\nn\nn\n")
	if _, err := byFile.run(); err != nil {
		t.Fatal(err)
	}
	if byFile.exists("src/license.ts") != true || strings.Contains(byFile.read(t, "package.json"), "imports") || len(*calls) != 0 {
		t.Fatalf("file by file: calls=%v", *calls)
	}
	all := newHarness(t, "hono-bun", nil)
	all.interactive("y\nn\na\n")
	if _, err := all.run(); err != nil {
		t.Fatal(err)
	}
	if !all.exists("src/license.dev.ts") || len(*calls) != 1 || strings.Join((*calls)[0], " ") != "bun add @marquekey/sdk" {
		t.Fatalf("apply all: %v", *calls)
	}
}

func TestWithoutATerminalOrYesInitAsksForConfirmation(t *testing.T) {
	h := newHarness(t, "hono-bun", nil)
	_, err := h.run()
	typed, ok := output.As[*output.Error](err)
	if !ok || typed.Code != "confirmation_required" || h.exists("src/license.ts") {
		t.Fatalf("%v", err)
	}
}

func TestDependencyUsesTheDetectedPackageManager(t *testing.T) {
	calls := stubRunner(t)
	for lock, want := range map[string]string{
		"bun.lock": "bun add @marquekey/sdk", "bun.lockb": "bun add @marquekey/sdk", "pnpm-lock.yaml": "pnpm add @marquekey/sdk",
		"yarn.lock": "yarn add @marquekey/sdk", "package-lock.json": "npm install @marquekey/sdk",
	} {
		h := newHarness(t, "cli-bin", nil)
		if err := os.WriteFile(filepath.Join(h.dir, lock), []byte(""), 0o644); err != nil {
			t.Fatal(err)
		}
		*calls = nil
		h.must(t, "--yes")
		if len(*calls) != 1 || strings.Join((*calls)[0], " ") != want {
			t.Fatalf("%s: %v", lock, *calls)
		}
	}
	goProject := newHarness(t, "go-cobra", nil)
	*calls = nil
	goProject.must(t, "--yes")
	if len(*calls) != 1 || strings.Join((*calls)[0], " ") != "go get marquekey.com/go" {
		t.Fatalf("go: %v", *calls)
	}
	declared := newHarness(t, "go-server", nil)
	*calls = nil
	declared.must(t, "--yes")
	if len(*calls) != 0 {
		t.Fatalf("the dependency is already declared: %v", *calls)
	}
}

func TestUncommittedFilesAreWarnedAbout(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git is not installed")
	}
	h := newHarness(t, "hono-bun", nil)
	git := func(args ...string) {
		command := exec.Command("git", append([]string{"-C", h.dir, "-c", "user.email=a@b.c", "-c", "user.name=t"}, args...)...)
		if out, err := command.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	git("init", "-q")
	git("add", ".")
	git("commit", "-q", "-m", "x")
	if err := os.WriteFile(filepath.Join(h.dir, "src", "index.ts"), []byte(h.read(t, "src/index.ts")+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	h.must(t, "--dry-run")
	found := false
	for _, warning := range h.app.Out.Warnings {
		found = found || (warning.Code == "uncommitted_changes" && strings.Contains(warning.Message, "src/index.ts"))
	}
	if !found {
		t.Fatalf("warnings: %v", h.app.Out.Warnings)
	}
}

func TestSignedInInitUsesTheProductAndItsTestKey(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1/products":
			_, _ = w.Write([]byte(`{"data":[{"id":"prod_01","slug":"acme","name":"Acme","srcUrl":"https://licenses.acme.test"},{"id":"prod_02","slug":"other","name":"Other","srcUrl":null}],"nextCursor":null}`))
		case "/v1/products/prod_01/public-keys":
			_, _ = w.Write([]byte(`{"productId":"prod_01","test":{"publicKey":"mk_pub_test_acme","kid":"k","status":"active"},"live":null}`))
		case "/v1/products/prod_02/public-keys":
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"code":"forbidden","message":"your role or scopes do not allow this action"}`))
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"code":"not_found","message":"no"}`))
		}
	}))
	defer server.Close()
	env := map[string]string{"MARQUEKEY_URL": server.URL, "MARQUEKEY_TOKEN": "mk_sk_test_abc"}
	h := newHarness(t, "hono-bun", env)
	h.app.Flags.Product = "acme"
	result := h.must(t, "--yes", "--no-install")
	license := h.read(t, "src/license.ts")
	if result.Source != "test" || result.Product != "prod_01" ||
		!strings.Contains(license, `product: "prod_01"`) || !strings.Contains(license, `publicKey: "mk_pub_test_acme"`) || !strings.Contains(license, `server: "https://licenses.acme.test"`) {
		t.Fatalf("%+v\n%s", result, license)
	}
	if !strings.Contains(h.read(t, "src/license.dev.ts"), "mk_pub_dev_") {
		t.Fatal("the development key is wired even when signed in")
	}
	var saved contexts.Saved
	if err := json.Unmarshal([]byte(h.read(t, ".marquekey/context.json")), &saved); err != nil || saved.Version != 1 || saved.Product != "prod_01" || saved.Mode != "test" {
		t.Fatalf("context.json = %+v %v", saved, err)
	}
	folder, err := contexts.Open(h.app)
	if err != nil || folder.Saved == nil || folder.Saved.Product != "prod_01" {
		t.Fatalf("the next command does not read the context: %+v %v", folder, err)
	}
	h.app.Flags.Product = ""
	if again := h.must(t, "--yes", "--no-install"); len(again.Changes) != 0 || again.Product != "prod_01" {
		t.Fatalf("a second init without --product changed %+v", again)
	}
	several := newHarness(t, "hono-bun", env)
	_, err = several.run("--yes", "--no-install")
	typed, ok := output.As[*output.Error](err)
	if !ok || typed.Code != "confirmation_required" {
		t.Fatalf("several products without --product: %v", err)
	}
	denied := newHarness(t, "hono-bun", env)
	denied.app.Flags.Product = "other"
	_, err = denied.run("--yes", "--no-install")
	if typed, ok := output.As[*output.Error](err); !ok || typed.Code != "forbidden" {
		t.Fatalf("the API error is hidden: %v", err)
	}
	missing := newHarness(t, "hono-bun", env)
	missing.app.Flags.Product = "nope"
	if _, err := missing.run("--yes", "--no-install"); err == nil {
		t.Fatal("unknown product")
	}
}

func TestUnifiedDiffHunks(t *testing.T) {
	before := "a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl\n"
	after := "a\nB\nc\nd\ne\nf\ng\nh\ni\nj\nk\nL\n"
	diff := unifiedDiff("x.txt", before, after, false)
	for _, want := range []string{"--- a/x.txt\n+++ b/x.txt\n", "@@ -1,5 +1,5 @@\n a\n-b\n+B\n c\n d\n e\n", "@@ -9,4 +9,4 @@\n i\n j\n k\n-l\n+L\n"} {
		if !strings.Contains(diff, want) {
			t.Fatalf("missing %q in\n%s", want, diff)
		}
	}
	created := unifiedDiff("n.txt", "", "one\ntwo\n", true)
	if !strings.Contains(created, "--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1,2 @@\n+one\n+two\n") {
		t.Fatalf("created:\n%s", created)
	}
}

func TestPackageJSONEditsKeepOrderIndentAndHTMLCharacters(t *testing.T) {
	source := "{\n\t\"name\": \"x\",\n\t\"scripts\": {\n\t\t\"dev\": \"bun a.ts && echo <ok>\"\n\t}\n}\n"
	pkg := newOrdered()
	if err := json.Unmarshal([]byte(source), pkg); err != nil {
		t.Fatal(err)
	}
	pkg.set("imports", "x")
	got := pkg.render(indentOf(source), true)
	want := "{\n\t\"name\": \"x\",\n\t\"scripts\": {\n\t\t\"dev\": \"bun a.ts && echo <ok>\"\n\t},\n\t\"imports\": \"x\"\n}\n"
	if got != want {
		t.Fatalf("got\n%s\nwant\n%s", got, want)
	}
}
