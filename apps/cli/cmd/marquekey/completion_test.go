package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func completionLab(t *testing.T, delay time.Duration) (*harness, *atomic.Int32) {
	t.Helper()
	requests := &atomic.Int32{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		time.Sleep(delay)
		w.Header().Set("Content-Type", "application/json")
		reply := func(value any) { _ = json.NewEncoder(w).Encode(value) }
		switch r.URL.Path {
		case "/v1/cli":
			reply(map[string]any{"api": "v1", "minimumCliVersion": "0.0.1"})
		case "/v1/credentials/current":
			reply(map[string]any{"kind": "api_key", "serverVersion": "0.0.0-dev"})
		case "/v1/licenses":
			reply(map[string]any{"data": []map[string]any{{"id": "lic_1"}, {"id": "lic_2"}}})
		default:
			problem(w, http.StatusNotFound, "route_not_found")
		}
	}))
	t.Cleanup(server.Close)
	h := newHarness(t)
	h.env["MARQUEKEY_URL"] = server.URL
	h.env["MARQUEKEY_TOKEN"] = "mk_sk_test_good"
	t.Chdir(t.TempDir())
	return h, requests
}

func candidates(run cliRun) []string {
	out := []string{}
	for _, line := range strings.Split(strings.TrimSpace(run.stdout), "\n") {
		if line != "" && !strings.HasPrefix(line, ":") && !strings.HasPrefix(line, "_activeHelp_") {
			out = append(out, line)
		}
	}
	return out
}

func TestCompletionListsTheValuesOfTheOpenAPIAndCachesThem(t *testing.T) {
	h, requests := completionLab(t, 0)
	first := h.run(t, terminals{}, "", "__complete", "api", "licenses", "revoke", "")
	got := strings.Join(candidates(first), "|")
	if got != "lic_1\tlic_1|lic_2\tlic_2" {
		t.Fatalf("%q %q", first.stdout, first.stderr)
	}
	before := requests.Load()
	second := h.run(t, terminals{}, "", "__complete", "api", "licenses", "revoke", "")
	if requests.Load() != before || strings.Join(candidates(second), "|") != got {
		t.Fatalf("the second completion asked again: %d -> %d", before, requests.Load())
	}
}

func TestCompletionOfTheModeNeedsNoServer(t *testing.T) {
	h := newHarness(t)
	run := h.run(t, terminals{}, "", "__complete", "api", "products", "list", "--mode", "")
	if got := strings.Join(candidates(run), "|"); got != "test|live" {
		t.Fatalf("%q", run.stdout)
	}
}

func TestCompletionGivesUpAfterOneSecondWithoutWriting(t *testing.T) {
	fast, _ := completionLab(t, 0)
	baselineStarted := time.Now()
	fast.run(t, terminals{}, "", "__complete", "api", "licenses", "revoke", "")
	baseline := time.Since(baselineStarted)
	h, _ := completionLab(t, 3*time.Second)
	started := time.Now()
	run := h.run(t, terminals{}, "", "__complete", "api", "licenses", "revoke", "")
	if elapsed := time.Since(started); elapsed > baseline+1200*time.Millisecond {
		t.Fatalf("took %s", elapsed)
	}
	if len(candidates(run)) != 0 || strings.Contains(run.stderr, "error") || !strings.Contains(run.stdout, "did not answer") {
		t.Fatalf("%q %q", run.stdout, run.stderr)
	}
}

func TestCompletionInstallWritesOneIdempotentBlock(t *testing.T) {
	h := newHarness(t)
	h.env["SHELL"] = "/bin/zsh"
	interactiveRun := func() cliRun { return h.run(t, interactive, "y\n", "completion", "install") }
	if run := interactiveRun(); run.code != 0 {
		t.Fatalf("%d %q", run.code, run.stderr)
	}
	interactiveRun()
	data, _ := os.ReadFile(filepath.Join(h.home, ".zshrc"))
	if strings.Count(string(data), "source <(marquekey completion zsh)") != 1 || !strings.Contains(string(data), "# marquekey completion end") {
		t.Fatalf("%q", data)
	}
	script := h.run(t, terminals{}, "", "completion", "fish")
	if !strings.Contains(script.stdout, "complete -c marquekey") {
		t.Fatalf("%q", script.stdout[:min(200, len(script.stdout))])
	}
}

func credentialLab(t *testing.T) (*harness, *[]string) {
	t.Helper()
	modes := &[]string{}
	var mu sync.Mutex
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		reply := func(value any) { _ = json.NewEncoder(w).Encode(value) }
		token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		switch r.URL.Path {
		case "/v1/cli":
			reply(map[string]any{"api": "v1", "minimumCliVersion": "0.0.1"})
		case "/v1/credentials/current":
			reply(map[string]any{"kind": "api_key", "serverVersion": "0.0.0-dev"})
		case "/v1/customers":
			mode := r.Header.Get("Marquekey-Mode")
			mu.Lock()
			*modes = append(*modes, mode)
			mu.Unlock()
			reply(map[string]any{"data": []map[string]any{{"id": "cus_" + strings.TrimPrefix(token, "mk_sk_test_") + "_" + mode, "name": "Initech"}}})
		default:
			problem(w, http.StatusNotFound, "route_not_found")
		}
	}))
	t.Cleanup(server.Close)
	h := newHarness(t)
	h.env["MARQUEKEY_URL"] = server.URL
	h.env["MARQUEKEY_TOKEN"] = "mk_sk_test_first"
	t.Chdir(t.TempDir())
	return h, modes
}

func TestCompletionAsksInTheModeOfTheFlagAndOfTheContext(t *testing.T) {
	h, modes := credentialLab(t)
	live := h.run(t, terminals{}, "", "__complete", "api", "customers", "get", "--mode", "live", "")
	if got := strings.Join(candidates(live), "|"); !strings.HasPrefix(got, "cus_first_live\t") {
		t.Fatalf("%q", live.stdout)
	}
	_ = os.MkdirAll(".marquekey", 0o755)
	_ = os.WriteFile(filepath.Join(".marquekey", "context.json"), []byte(`{"version":1,"mode":"test"}`), 0o644)
	test := h.run(t, terminals{}, "", "__complete", "api", "customers", "get", "")
	if got := strings.Join(candidates(test), "|"); !strings.HasPrefix(got, "cus_first_test\t") {
		t.Fatalf("%q", test.stdout)
	}
	if strings.Join(*modes, ",") != "live,test" {
		t.Fatalf("modes %v", *modes)
	}
}

func TestCompletionDoesNotShareTheCacheBetweenCredentialsOfTheSameURL(t *testing.T) {
	h, modes := credentialLab(t)
	first := h.run(t, terminals{}, "", "__complete", "api", "customers", "get", "")
	h.env["MARQUEKEY_TOKEN"] = "mk_sk_test_second"
	second := h.run(t, terminals{}, "", "__complete", "api", "customers", "get", "")
	if !strings.HasPrefix(strings.Join(candidates(first), "|"), "cus_first_") || !strings.HasPrefix(strings.Join(candidates(second), "|"), "cus_second_") || len(*modes) != 2 {
		t.Fatalf("first %q, second %q, %d requests", first.stdout, second.stdout, len(*modes))
	}
}
