package conformance

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"
)

const fakeVerifierEnv = "MARQUEKEY_CONFORMANCE_TEST_VERIFIER"

func TestMain(m *testing.M) {
	if behavior := os.Getenv(fakeVerifierEnv); behavior != "" {
		runFakeVerifier(behavior)
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func runFakeVerifier(behavior string) {
	if behavior == "serve" {
		if err := ServeAdapter(os.Stdin, os.Stdout); err != nil {
			os.Exit(1)
		}
		return
	}
	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 1<<20), 1<<20)
	for scanner.Scan() {
		var request struct {
			ID string `json:"id"`
		}
		_ = json.Unmarshal(scanner.Bytes(), &request)
		switch {
		case behavior == "hang":
			time.Sleep(time.Hour)
		case behavior == "exit":
			os.Exit(3)
		case strings.HasPrefix(behavior, "stray:") && request.ID == strings.TrimPrefix(behavior, "stray:"):
			fmt.Println("stray debug output")
		case strings.HasPrefix(behavior, "nested:") && request.ID == strings.TrimPrefix(behavior, "nested:"):
			fmt.Println(strings.Repeat("[", 30000000))
			continue
		}
		reply := answer(scanner.Bytes())
		fmt.Println(string(reply))
	}
}

func fakeVerifier(t *testing.T, behavior string) Command {
	t.Setenv(fakeVerifierEnv, behavior)
	return Command{Path: os.Args[0]}
}

func buildVectors(t *testing.T, limit int) []Vector {
	var selected []Vector
	for _, vector := range loadTestVectors(t) {
		if (vector.Build == "dev-root") == devBuild && (limit == 0 || len(selected) < limit) {
			selected = append(selected, vector)
		}
	}
	return selected
}

func runWith(vectors []Vector, verifier Command, timeout time.Duration) Report {
	return Run(Options{Vectors: vectors, Verifier: verifier, DevRootVerifier: &verifier, Timeout: timeout})
}

func TestRunnerPassesTheGoVerifierProcess(t *testing.T) {
	vectors := buildVectors(t, 0)
	report := runWith(vectors, fakeVerifier(t, "serve"), 10*time.Second)
	if report.Passed != len(vectors) || report.Total != len(vectors) {
		t.Fatalf("report: %s", FormatReport(report))
	}
}

func TestHangingVerifierTimesOutPerVector(t *testing.T) {
	report := runWith(buildVectors(t, 3), fakeVerifier(t, "hang"), 200*time.Millisecond)
	for _, result := range report.Results {
		if result.Status != StatusTimeout {
			t.Fatalf("expected timeouts, got %s", FormatReport(report))
		}
	}
}

func TestExitingVerifierFailsAndRestarts(t *testing.T) {
	report := runWith(buildVectors(t, 2), fakeVerifier(t, "exit"), 5*time.Second)
	if report.Failed != 2 || report.TimedOut != 0 {
		t.Fatalf("report: %s", FormatReport(report))
	}
}

func TestStrayLineFailsOneVectorOnly(t *testing.T) {
	vectors := buildVectors(t, 6)
	report := runWith(vectors, fakeVerifier(t, "stray:"+vectors[0].ID), 10*time.Second)
	statuses := make([]Status, 0, len(report.Results))
	for _, result := range report.Results {
		statuses = append(statuses, result.Status)
	}
	want := []Status{StatusFailed}
	for range vectors[1:] {
		want = append(want, StatusPassed)
	}
	if fmt.Sprint(statuses) != fmt.Sprint(want) {
		t.Fatalf("statuses %v", statuses)
	}
}

func TestDeeplyNestedReplyFailsOneVectorOnly(t *testing.T) {
	vectors := buildVectors(t, 3)
	report := runWith(vectors, fakeVerifier(t, "nested:"+vectors[0].ID), 10*time.Second)
	if report.Failed != 1 || report.Passed != 2 || report.Results[0].Status != StatusFailed {
		t.Fatalf("report: %s", FormatReport(report))
	}
}

func TestMissingVerifierFailsEveryVector(t *testing.T) {
	report := runWith(buildVectors(t, 2), Command{Path: "/nonexistent/verifier"}, DefaultTimeout)
	if report.Failed != 2 {
		t.Fatalf("report: %s", FormatReport(report))
	}
}

func runMain(t *testing.T, args ...string) (string, int) {
	t.Helper()
	var stdout, stderr bytes.Buffer
	code := Main(args, &stdout, &stderr)
	return stdout.String(), code
}

func TestReportTextAndExitCodes(t *testing.T) {
	if devBuild {
		t.Skip("the report texts are those of the default build")
	}
	verifier := fakeVerifier(t, "serve").Path
	out, code := runMain(t, "--vectors", vectorsDir, "--filter", "errors/crit", verifier)
	if code != 0 || out != "passed 1/1, failed 0, timed out 0, skipped 0\n" {
		t.Fatalf("crit: %d %q", code, out)
	}
	out, code = runMain(t, "--vectors", vectorsDir, "--filter", "valid/dev-root", verifier)
	if code != 1 || out != "SKIP valid/dev-root\npassed 1/2, failed 0, timed out 0, skipped 1\n" {
		t.Fatalf("skip: %d %q", code, out)
	}
	out, code = runMain(t, "--vectors", vectorsDir, "--filter", "nothing", verifier)
	if code != 1 || out != "passed 0/0, failed 0, timed out 0, skipped 0\n" {
		t.Fatalf("empty: %d %q", code, out)
	}
	for _, args := range [][]string{{}, {"--timeout"}, {"--timeout", "0", verifier}, {"--timeout", "1.5", verifier}, {"--bogus", "x", verifier}, {verifier, "--dev-root-command"}} {
		if _, code := runMain(t, args...); code != 2 {
			t.Fatalf("usage %v: exit %d", args, code)
		}
	}
}

func TestFailureReportListsFieldDiffs(t *testing.T) {
	vector := Vector{ID: "x", value: &jsObject{}, idValue: newJSString("x")}
	vector.value.set(newJSString("expected"), mustParse(t, `{"result":"error","code":"wrong_audience"}`))
	result := judge(vector, reply{line: []byte(`{"id":"x","result":"valid","features":["b","a"],"zz":1e21}`)})
	report := Report{Total: 1, Failed: 1, Results: []VectorResult{result}}
	want := "FAIL x\n" +
		"  code: expected \"wrong_audience\", got undefined\n" +
		"  features: expected undefined, got [\"b\",\"a\"]\n" +
		"  result: expected \"error\", got \"valid\"\n" +
		"  zz: expected undefined, got 1e+21\n" +
		"passed 0/1, failed 1, timed out 0, skipped 0"
	if got := FormatReport(report); got != want {
		t.Fatalf("report:\n%s", got)
	}
}

func mustParse(t *testing.T, text string) any {
	t.Helper()
	value, err := parseJS([]byte(text))
	if err != nil {
		t.Fatalf("parse %s: %v", text, err)
	}
	return value
}
