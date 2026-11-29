package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/output"

	"github.com/spf13/cobra"
)

func TestEveryOperationProducesOneCommandAndNoTwoCollide(t *testing.T) {
	document, err := LoadDocument()
	if err != nil {
		t.Fatal(err)
	}
	parent := Command()
	a := &app.App{Name: "marquekey", Out: &output.Printer{}}
	if err := AddOperations(parent, a, nil, nil); err != nil {
		t.Fatal(err)
	}
	seen := map[string]string{}
	for _, operation := range document.Operations() {
		resource, name, _ := strings.Cut(operation.OperationID, ".")
		found, _, err := parent.Find([]string{Kebab(resource), Kebab(name)})
		if err != nil || found.Annotations["operationId"] != operation.OperationID {
			t.Errorf("%s has no command (%v)", operation.OperationID, err)
			continue
		}
		path := found.CommandPath()
		if other, ok := seen[path]; ok {
			t.Errorf("%s and %s are both %s", other, operation.OperationID, path)
		}
		seen[path] = operation.OperationID
	}
	if len(seen) != len(document.Operations()) || len(seen) < 100 {
		t.Fatalf("%d commands for %d operations", len(seen), len(document.Operations()))
	}
}

type recorder struct {
	requests []*http.Request
	bodies   []string
	server   *httptest.Server
}

func newRecorder(t *testing.T, handler func(w http.ResponseWriter, r *http.Request)) *recorder {
	t.Helper()
	rec := &recorder{}
	rec.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data := new(bytes.Buffer)
		_, _ = data.ReadFrom(r.Body)
		rec.requests = append(rec.requests, r)
		rec.bodies = append(rec.bodies, data.String())
		handler(w, r)
	}))
	t.Cleanup(rec.server.Close)
	return rec
}

func runGenerated(t *testing.T, rec *recorder, stdin string, args ...string) (*bytes.Buffer, error) {
	t.Helper()
	return runConfirmed(t, rec, nil, stdin, args...)
}

func runConfirmed(t *testing.T, rec *recorder, confirm ConfirmFunc, stdin string, args ...string) (*bytes.Buffer, error) {
	t.Helper()
	stdout := &bytes.Buffer{}
	a := &app.App{Name: "marquekey", Stdin: strings.NewReader(stdin), Stdout: stdout, Stderr: &bytes.Buffer{}, Getenv: func(string) string { return "" }, Out: &output.Printer{Stdout: stdout, Stderr: &bytes.Buffer{}, JSON: true}}
	parent := &cobra.Command{Use: "marquekey", SilenceErrors: true, SilenceUsage: true}
	generated := Command()
	parent.AddCommand(generated)
	client, _ := NewClient(rec.server.URL, "mk_sk_test_test", "ua")
	if err := AddOperations(generated, a, func(context.Context) (Caller, error) { return client, nil }, confirm); err != nil {
		t.Fatal(err)
	}
	parent.SetArgs(append([]string{"api"}, args...))
	return stdout, parent.Execute()
}

func TestPathParametersArePositionalAndFieldsAreFlagsOverTheBody(t *testing.T) {
	rec := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":"prd_1","name":"x"}`))
	})
	stdout, err := runGenerated(t, rec, `{"name":"from-stdin","labelsReporting":true}`, "products", "update", "prd_1", "--body", "-", "--name", "x")
	if err != nil {
		t.Fatal(err)
	}
	request := rec.requests[0]
	if request.Method != http.MethodPatch || request.URL.Path != "/v1/products/prd_1" {
		t.Fatalf("request = %s %s %v", request.Method, request.URL, request.Header)
	}
	var body map[string]any
	_ = json.Unmarshal([]byte(rec.bodies[0]), &body)
	if body["name"] != "x" || body["labelsReporting"] != true {
		t.Fatalf("body = %v", body)
	}
	if !strings.Contains(stdout.String(), `"ok":true`) {
		t.Fatalf("stdout = %s", stdout)
	}
}

func TestEnumsAndTypesAreCheckedBeforeSending(t *testing.T) {
	rec := newRecorder(t, func(http.ResponseWriter, *http.Request) {})
	_, err := runGenerated(t, rec, "", "products", "create", "--name", "x", "--slug", "x", "--sale-mode", "nope")
	if typed, ok := err.(*output.Error); !ok || typed.Code != "invalid_flag" || len(rec.requests) != 0 {
		t.Fatalf("err = %v, requests = %d", err, len(rec.requests))
	}
}

func TestAllFollowsTheCursorAndJoinsTheItems(t *testing.T) {
	rec := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Query().Get("cursor") == "" {
			_, _ = w.Write([]byte(`{"data":[{"id":"a"}],"nextCursor":"c1"}`))
			return
		}
		_, _ = w.Write([]byte(`{"data":[{"id":"b"}],"nextCursor":null}`))
	})
	stdout, err := runGenerated(t, rec, "", "events", "list", "--all")
	if err != nil {
		t.Fatal(err)
	}
	if len(rec.requests) != 2 || rec.requests[1].URL.Query().Get("cursor") != "c1" || !strings.Contains(stdout.String(), `"data":[{"id":"a"},{"id":"b"}]`) {
		t.Fatalf("requests %d, stdout %s", len(rec.requests), stdout)
	}
}

func TestWritesAskForConfirmationUnlessYesAndReadsNever(t *testing.T) {
	rec := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[],"nextCursor":null}`))
	})
	asked := []string{}
	confirm := func(_ context.Context, _ Caller, action string, _ bool) error {
		asked = append(asked, action)
		return &output.Error{Code: "confirmation_required", Message: "no terminal", Exit: 2}
	}
	_, err := runConfirmed(t, rec, confirm, "", "products", "update", "prd_1", "--name", "x")
	if typed, ok := err.(*output.Error); !ok || typed.Code != "confirmation_required" || len(rec.requests) != 0 {
		t.Fatalf("err = %v, requests = %d", err, len(rec.requests))
	}
	if _, err := runConfirmed(t, rec, confirm, "", "products", "update", "prd_1", "--name", "x", "--yes"); err != nil || len(rec.requests) != 1 {
		t.Fatalf("--yes: err = %v, requests = %d", err, len(rec.requests))
	}
	if _, err := runConfirmed(t, rec, confirm, "", "products", "list"); err != nil || len(rec.requests) != 2 {
		t.Fatalf("read: err = %v, requests = %d", err, len(rec.requests))
	}
	if len(asked) != 1 || asked[0] != "products.update" {
		t.Fatalf("asked = %v", asked)
	}
}

func TestOperationsThatAlwaysWriteLiveAskForConfirmationWithTheLiveFlag(t *testing.T) {
	rec := newRecorder(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{}`))
	})
	live := map[string]bool{}
	confirm := func(_ context.Context, _ Caller, action string, writesLive bool) error {
		live[action] = writesLive
		return &output.Error{Code: "confirmation_required", Message: "no terminal", Exit: 2}
	}
	_, err := runConfirmed(t, rec, confirm, "", "products", "go-live", "prd_1")
	if typed, ok := err.(*output.Error); !ok || typed.Code != "confirmation_required" || len(rec.requests) != 0 {
		t.Fatalf("err = %v, requests = %d", err, len(rec.requests))
	}
	if _, err := runConfirmed(t, rec, confirm, "", "products", "update", "prd_1", "--name", "x"); err == nil {
		t.Fatal("update should ask")
	}
	if !live["products.goLive"] || !live["products.update"] {
		t.Fatalf("live = %v", live)
	}
}
