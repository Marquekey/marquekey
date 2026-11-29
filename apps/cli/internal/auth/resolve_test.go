package auth

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/output"
	"github.com/marquekey/marquekey/apps/cli/internal/profiles"
)

func testLocal(t *testing.T, names ...string) *Local {
	t.Helper()
	store := profiles.Store{Dir: t.TempDir(), CacheDir: t.TempDir(), GOOS: "linux"}
	keyring := &fakeKeyring{values: map[string]string{}}
	local := &Local{
		Store:       store,
		Config:      &profiles.Config{Version: 1, Profiles: map[string]*profiles.Profile{}},
		Credentials: Credentials{Service: "marquekey", Prefix: "MARQUEKEY_", Store: store, Keyring: keyring},
	}
	for _, name := range names {
		local.Config.Profiles[name] = &profiles.Profile{
			URL:        "https://" + name,
			Credential: profiles.Credential{Kind: profiles.CredentialAPIKey, Storage: profiles.StorageKeychain},
		}
		keyring.values["marquekey/"+name] = "mk_sk_test_" + strings.ReplaceAll(name, ".", "")
	}
	return local
}

func testApp(env map[string]string) *app.App {
	return &app.App{
		Name:   "marquekey",
		Prefix: "MARQUEKEY_",
		Getenv: func(name string) string { return env[name] },
		Out:    &output.Printer{Stdout: &bytes.Buffer{}, Stderr: &bytes.Buffer{}},
	}
}

func TestTheProfileComesFromTheFlagThenTheVariablesThenTheFolderThenTheActive(t *testing.T) {
	local := testLocal(t, "flag.dev", "env.dev", "url.dev", "linked.dev", "active.dev")
	local.Config.Current = "active.dev"
	cases := []struct {
		flag   string
		env    map[string]string
		folder string
		want   string
		source string
	}{
		{"flag.dev", map[string]string{"MARQUEKEY_PROFILE": "env.dev", "MARQUEKEY_URL": "https://url.dev", "MARQUEKEY_TOKEN": "mk_sk_test_env"}, "linked.dev", "flag.dev", SourceFlag},
		{"", map[string]string{"MARQUEKEY_PROFILE": "env.dev"}, "linked.dev", "env.dev", SourceEnv},
		{"", map[string]string{"MARQUEKEY_URL": "url.dev"}, "linked.dev", "url.dev", SourceEnv},
		{"", nil, "linked.dev", "linked.dev", SourceLink},
		{"", nil, "", "active.dev", SourceActive},
		{"", nil, "deleted.dev", "active.dev", SourceActive},
	}
	for _, c := range cases {
		a := testApp(c.env)
		a.Flags.Profile = c.flag
		target, err := local.Resolve(a, c.folder)
		if err != nil || target.Profile != c.want || target.ProfileSource != c.source {
			t.Errorf("flag %q env %v folder %q: %+v %v", c.flag, c.env, c.folder, target, err)
		}
	}
}

func TestAnExplicitProfileIgnoresTheTokenVariable(t *testing.T) {
	local := testLocal(t, "panel.acme.dev")
	a := testApp(map[string]string{"MARQUEKEY_TOKEN": "mk_sk_test_from_env", "MARQUEKEY_URL": "https://other.dev"})
	a.Flags.Profile = "panel.acme.dev"
	target, err := local.Resolve(a, "")
	if err != nil || target.Token != "mk_sk_test_panelacmedev" || target.Origin != "https://panel.acme.dev" {
		t.Fatalf("%+v %v", target, err)
	}
}

func TestVariablesWorkWithoutAProfile(t *testing.T) {
	local := testLocal(t)
	a := testApp(map[string]string{"MARQUEKEY_TOKEN": "mk_sk_test_ci", "MARQUEKEY_URL": "https://panel.acme.dev/"})
	target, err := local.Resolve(a, "")
	if err != nil || target.Profile != "" || target.Token != "mk_sk_test_ci" || target.Origin != "https://panel.acme.dev" || !target.FromEnvToken {
		t.Fatalf("%+v %v", target, err)
	}
}

func TestATokenWithoutAURLIsNeverSentToTheActiveProfile(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { requests.Add(1) }))
	defer server.Close()
	local := testLocal(t, "active.dev")
	local.Config.Profiles["active.dev"].URL = server.URL
	local.Config.Current = "active.dev"
	_, err := local.Resolve(testApp(map[string]string{"MARQUEKEY_TOKEN": "mk_sk_test_other_customer"}), "")
	typed, ok := output.As[*output.Error](err)
	if !ok || typed.Code != "credential_missing" || typed.ExitCode() != 3 || !strings.Contains(typed.Next[0].Command, "MARQUEKEY_URL") {
		t.Fatalf("err = %v", err)
	}
	if requests.Load() != 0 {
		t.Fatal("a request reached the instance of the active profile")
	}
}

func TestWithoutAnyCredentialTheNextCommandIsLogin(t *testing.T) {
	_, err := testLocal(t).Resolve(testApp(nil), "")
	typed, ok := output.As[*output.Error](err)
	if !ok || typed.Code != "credential_missing" || typed.Next[0].Command != "marquekey auth login" {
		t.Fatalf("err = %v", err)
	}
}
