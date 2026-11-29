package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"testing"
)

func runCLI(t *testing.T, tty terminals, args ...string) (int, string, string) {
	t.Helper()
	stdout, stderr := &bytes.Buffer{}, &bytes.Buffer{}
	tty.stdinFd = -1
	code := run(context.Background(), args, func(string) string { return "" }, strings.NewReader(""), stdout, stderr, tty)
	return code, stdout.String(), stderr.String()
}

func TestAMistypedCommandSuggestsAnExistingOne(t *testing.T) {
	code, stdout, _ := runCLI(t, terminals{}, "/usr/local/bin/marquekey", "complet")
	if code != 2 {
		t.Fatalf("exit = %d", code)
	}
	var document struct {
		OK       bool `json:"ok"`
		ExitCode int  `json:"exitCode"`
		Error    struct {
			Code        string   `json:"code"`
			Suggestions []string `json:"suggestions"`
		} `json:"error"`
	}
	if err := json.Unmarshal([]byte(stdout), &document); err != nil {
		t.Fatalf("not JSON: %q", stdout)
	}
	if document.OK || document.ExitCode != 2 || document.Error.Code != "invalid_flag" || document.Error.Suggestions[0] != "completion" {
		t.Fatalf("document = %+v", document)
	}
}

func TestTheNameOfTheBinaryIsFixed(t *testing.T) {
	code, _, stderr := runCLI(t, terminals{stdout: true, stderr: true}, "/opt/acmectl", "complet")
	if code != 2 || !strings.Contains(stderr, "marquekey --help") {
		t.Fatalf("exit %d, stderr %q", code, stderr)
	}
	code, stdout, _ := runCLI(t, terminals{stdout: true}, "acmectl", "--help")
	if code != 0 || !strings.Contains(stdout, "marquekey [command]") || strings.Contains(stdout, "acmectl") {
		t.Fatalf("exit %d, help %q", code, stdout)
	}
}

func TestVersionPrintsTheNameAndVersion(t *testing.T) {
	code, stdout, _ := runCLI(t, terminals{stdout: true}, "x", "--version")
	if code != 0 || stdout != "marquekey "+version+"\n" {
		t.Fatalf("exit %d, stdout %q", code, stdout)
	}
}

func TestJSONFalseForcesTextInAPipe(t *testing.T) {
	_, stdout, stderr := runCLI(t, terminals{}, "marquekey", "complet", "--json=false")
	if stdout != "" || !strings.Contains(stderr, "error: unknown command complet") {
		t.Fatalf("stdout %q, stderr %q", stdout, stderr)
	}
}

func TestCommandsJSONMatchesTheBinaryAndDeclaresTheOutput(t *testing.T) {
	code, stdout, _ := runCLI(t, terminals{}, "marquekey", "commands", "--json")
	if code != 0 {
		t.Fatalf("exit %d", code)
	}
	committed, err := os.ReadFile("../../commands.json")
	if err != nil {
		t.Fatal(err)
	}
	var fromBinary, fromFile any
	_ = json.Unmarshal([]byte(stdout), &fromBinary)
	_ = json.Unmarshal(committed, &fromFile)
	if !reflect.DeepEqual(fromBinary, fromFile) {
		t.Fatal("commands.json is not up to date: run bun run --filter @marquekey/cli generate")
	}
	var tree struct {
		Result commandTree `json:"result"`
	}
	_ = json.Unmarshal([]byte(stdout), &tree)
	outputs := map[string]string{}
	for _, command := range tree.Result.Commands {
		outputs[command.Path] = command.Output
	}
	if outputs["api products list"] != "document" || outputs["completion install"] != "text" || outputs["commands"] != "document" {
		t.Fatalf("outputs = %v", outputs)
	}
}

func TestAGeneratedCommandPrintsTheEnvelopeOfTheAPI(t *testing.T) {
	var mode, auth string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path != "/v1/products" {
			problem(w, http.StatusNotFound, "not_found")
			return
		}
		mode, auth = r.Header.Get("Marquekey-Mode"), r.Header.Get("Authorization")
		_, _ = w.Write([]byte(`{"data":[{"id":"prod_1","slug":"acme"}],"nextCursor":null}`))
	}))
	defer server.Close()
	h := newHarness(t)
	h.env["MARQUEKEY_URL"] = server.URL
	h.env["MARQUEKEY_TOKEN"] = "mk_sk_test_good"
	t.Chdir(t.TempDir())
	result := h.run(t, terminals{}, "", "api", "products", "list", "--mode", "test", "--json")
	document := result.document(t)
	data, _ := document["result"].(map[string]any)["data"].([]any)
	if result.code != 0 || document["ok"] != true || len(data) != 1 || document["warnings"] == nil {
		t.Fatalf("exit %d: %s", result.code, result.stdout)
	}
	if mode != "test" || auth != "Bearer mk_sk_test_good" {
		t.Fatalf("mode %q, authorization %q", mode, auth)
	}
	missing := h.run(t, terminals{}, "", "api", "products", "get", "nope", "--json")
	if missing.code != 5 || missing.errorCode(t) != "not_found" {
		t.Fatalf("exit %d: %s", missing.code, missing.stdout)
	}
}

func TestOnlyTheOperationsOfABrowserSessionRequireASessionAndTheDashboardOnesSaySo(t *testing.T) {
	_, stdout, _ := runCLI(t, terminals{}, "marquekey", "commands", "--json")
	var tree struct {
		Result commandTree `json:"result"`
	}
	if err := json.Unmarshal([]byte(stdout), &tree); err != nil {
		t.Fatal(err)
	}
	session := map[string]bool{}
	for _, command := range tree.Result.Commands {
		session[command.Path] = command.RequiresSession
	}
	if session["api licenses list"] || session["api api-keys create"] || !session["api me get"] {
		t.Fatalf("requiresSession: licenses list %v, api-keys create %v, me get %v", session["api licenses list"], session["api api-keys create"], session["api me get"])
	}
	_, list, _ := runCLI(t, terminals{}, "marquekey", "api", "licenses", "list", "--help")
	_, create, _ := runCLI(t, terminals{}, "marquekey", "api", "api-keys", "create", "--help")
	if strings.Contains(list, "browser sign-in") || strings.Contains(list, "dashboard") || !strings.Contains(create, "Only a person signed in to the dashboard") {
		t.Fatalf("licenses list help:\n%s\napi-keys create help:\n%s", list, create)
	}
}
