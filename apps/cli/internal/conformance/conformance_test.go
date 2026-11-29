package conformance

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	runner "marquekey.com/go/format/conformance"
)

const fakeVerifierEnv = "MARQUEKEY_CLI_CONFORMANCE_FAKE"

var (
	repoRoot   = filepath.Join("..", "..", "..", "..")
	vectorsDir = filepath.Join(repoRoot, "packages", "format", "vectors", "v1")
	tsFormat   = filepath.Join(repoRoot, "packages", "format")
)

func TestMain(m *testing.M) {
	if os.Getenv(fakeVerifierEnv) == "ignore-audience" {
		ignoreAudience()
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func serveOne(line []byte) []byte {
	var out bytes.Buffer
	_ = runner.ServeAdapter(bytes.NewReader(append(line, '\n')), &out)
	return out.Bytes()
}

func ignoreAudience() {
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 1<<20), 1<<24)
	for scanner.Scan() {
		reply := serveOne(scanner.Bytes())
		var outcome struct {
			Code string `json:"code"`
		}
		_ = json.Unmarshal(reply, &outcome)
		if outcome.Code == "wrong_audience" {
			reply = retryWithOtherProducts(scanner.Bytes(), reply)
		}
		_, _ = os.Stdout.Write(reply)
	}
}

func retryWithOtherProducts(line []byte, reply []byte) []byte {
	var request map[string]json.RawMessage
	var input map[string]json.RawMessage
	if json.Unmarshal(line, &request) != nil || json.Unmarshal(request["input"], &input) != nil {
		return reply
	}
	for _, product := range []string{`"prod_vectors"`, `"prod_vectors_other"`} {
		input["product"] = json.RawMessage(product)
		request["input"], _ = json.Marshal(input)
		changed, _ := json.Marshal(request)
		retry := serveOne(changed)
		var outcome struct {
			Code string `json:"code"`
		}
		if json.Unmarshal(retry, &outcome) == nil && outcome.Code != "wrong_audience" {
			return retry
		}
	}
	return reply
}

func TestEmbeddedVectorsAreTheFormatVectors(t *testing.T) {
	sub, err := fs.Sub(embedded, "vectors/v1")
	if err != nil {
		t.Fatal(err)
	}
	collect := func(fsys fs.FS) map[string]string {
		files := map[string]string{}
		err := fs.WalkDir(fsys, ".", func(path string, entry fs.DirEntry, err error) error {
			if err != nil || entry.IsDir() {
				return err
			}
			data, err := fs.ReadFile(fsys, path)
			files[path] = string(data)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return files
	}
	embeddedFiles, sourceFiles := collect(sub), collect(os.DirFS(vectorsDir))
	if len(sourceFiles) == 0 {
		t.Fatal("no vectors in packages/format/vectors/v1")
	}
	for path, data := range sourceFiles {
		if embeddedFiles[path] != data {
			t.Fatalf("%s differs from packages/format/vectors/v1: run bun run --filter @marquekey/cli vectors", path)
		}
	}
	if len(embeddedFiles) != len(sourceFiles) {
		t.Fatalf("%d embedded files, %d in packages/format/vectors/v1: run bun run --filter @marquekey/cli vectors", len(embeddedFiles), len(sourceFiles))
	}
}

func goBuild(t *testing.T, name string, args ...string) runner.Command {
	t.Helper()
	path := filepath.Join(t.TempDir(), name)
	out, err := exec.Command("go", append([]string{"build", "-o", path}, args...)...).CombinedOutput()
	if err != nil {
		t.Fatalf("go build %v: %v\n%s", args, err, out)
	}
	return runner.Command{Path: path}
}

func bunScript(t *testing.T, script string, extra ...string) runner.Command {
	t.Helper()
	bun, err := exec.LookPath("bun")
	if err != nil {
		if os.Getenv("CI") != "" {
			t.Fatal("bun is not installed; the TypeScript verifier and runner need it")
		}
		t.Skip("bun is not installed; the TypeScript verifier and runner need it")
	}
	path, err := filepath.Abs(filepath.Join(tsFormat, script))
	if err != nil {
		t.Fatal(err)
	}
	return runner.Command{Path: bun, Args: append(extra, path)}
}

func notPassed(report runner.Report) []string {
	ids := []string{}
	for _, result := range report.Results {
		if result.Status != runner.StatusPassed {
			ids = append(ids, result.ID)
		}
	}
	return ids
}

func tsReport(t *testing.T, standard runner.Command, devRoot runner.Command) (string, int) {
	t.Helper()
	cli := bunScript(t, "conformance/cli.ts")
	vectors, err := filepath.Abs(vectorsDir)
	if err != nil {
		t.Fatal(err)
	}
	args := append(append(append(cli.Args, "--vectors", vectors, standard.Path), standard.Args...), "--dev-root-command", devRoot.Path)
	command := exec.Command(cli.Path, append(args, devRoot.Args...)...)
	var stdout bytes.Buffer
	command.Stdout = &stdout
	err = command.Run()
	code := 0
	if exit, ok := err.(*exec.ExitError); ok {
		code = exit.ExitCode()
	} else if err != nil {
		t.Fatal(err)
	}
	return stdout.String(), code
}

func TestGoAndTypeScriptRunnersGiveTheSameReport(t *testing.T) {
	if testing.Short() {
		t.Skip("builds the verifiers and runs every vector several times")
	}
	vectors, err := EmbeddedVectors()
	if err != nil {
		t.Fatal(err)
	}
	goVerifier := goBuild(t, "format-verify", "marquekey.com/go/format/cmd/format-verify")
	goDevVerifier := goBuild(t, "format-verify-dev", "-tags", "marquekeydev", "marquekey.com/go/format/cmd/format-verify")
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv(fakeVerifierEnv, "ignore-audience")
	audienceFailures := []string{"artifacts/other-product", "errors/wrong-audience", "requests/activation-wrong-audience"}
	cases := []struct {
		name     string
		standard func(*testing.T) runner.Command
		devRoot  func(*testing.T) runner.Command
		failing  []string
	}{
		{"go verifier", func(*testing.T) runner.Command { return goVerifier }, func(*testing.T) runner.Command { return goDevVerifier }, []string{}},
		{"go verifier that ignores aud", func(*testing.T) runner.Command { return runner.Command{Path: executable} }, func(*testing.T) runner.Command { return goDevVerifier }, audienceFailures},
		{"typescript verifier", func(t *testing.T) runner.Command { return bunScript(t, "bin/format-verify-cli.ts") }, func(t *testing.T) runner.Command {
			return bunScript(t, "bin/format-verify-cli.ts", "--conditions=marquekey-dev-root")
		}, []string{}},
		{"typescript verifier that ignores aud", func(t *testing.T) runner.Command { return bunScript(t, "conformance/fixtures/broken-audience.ts") }, func(t *testing.T) runner.Command {
			return bunScript(t, "conformance/fixtures/broken-audience.ts", "--conditions=marquekey-dev-root")
		}, audienceFailures},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			standard, devRoot := tc.standard(t), tc.devRoot(t)
			report := runner.Run(runner.Options{Vectors: vectors, Verifier: standard, DevRootVerifier: &devRoot, Timeout: 10 * time.Second})
			if got := notPassed(report); !slices.Equal(got, tc.failing) || report.Total != len(vectors) {
				t.Fatalf("vectors that did not pass: %v, want %v\n%s", got, tc.failing, runner.FormatReport(report))
			}
			for _, result := range report.Results {
				if result.Status == runner.StatusFailed && len(result.Diffs) == 0 {
					t.Fatalf("%s failed without a field diff", result.ID)
				}
			}
			text, code := tsReport(t, standard, devRoot)
			wantCode := 1
			if len(tc.failing) == 0 {
				wantCode = 0
			}
			if goText := runner.FormatReport(report) + "\n"; text != goText || code != wantCode {
				t.Fatalf("TypeScript runner (exit %d):\n%s\nGo runner:\n%s", code, text, goText)
			}
		})
	}
}

func TestCategoriesCountEveryResultInItsCategory(t *testing.T) {
	report := runner.Report{Total: 4, Passed: 1, Failed: 1, TimedOut: 1, Skipped: 1, Results: []runner.VectorResult{
		{ID: "valid/a", Category: "valid", Status: runner.StatusPassed},
		{ID: "errors/a", Category: "errors", Status: runner.StatusFailed, Diffs: []runner.FieldDiff{{Field: "code", Expected: `"x"`, Actual: `"y"`}}},
		{ID: "errors/b", Category: "errors", Status: runner.StatusTimeout},
		{ID: "valid/b", Category: "valid", Status: runner.StatusSkipped},
	}}
	want := "errors       passed 0/2, failed 1, timed out 1, skipped 0\n" +
		"valid        passed 1/2, failed 0, timed out 0, skipped 1\n" +
		"\n" +
		"FAIL errors/a\n" +
		"  code: expected \"x\", got \"y\"\n" +
		"TIMEOUT errors/b\n" +
		"SKIP valid/b\n" +
		"passed 1/4, failed 1, timed out 1, skipped 1"
	if got := FormatText(report); got != want {
		t.Fatalf("text:\n%s", got)
	}
	failures, _ := json.Marshal(Failures(report))
	if !strings.Contains(string(failures), `{"id":"errors/a","category":"errors","status":"failed","diffs":[{"field":"code","expected":"\"x\"","actual":"\"y\""}]}`) {
		t.Fatalf("failures: %s", failures)
	}
}
