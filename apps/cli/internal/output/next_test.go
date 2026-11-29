package output

import "testing"

func TestNextCommandsUseTheNameOfTheBinaryAndTheProfileInUse(t *testing.T) {
	c := NextContext{Name: "marquekey", Prefix: "MARQUEKEY_", Profile: "prod", CredentialKind: "cli_session"}
	if got := NextFor("credential_invalid", c)[0].Command; got != "marquekey auth login --browser --profile prod" {
		t.Errorf("credential_invalid = %q", got)
	}
	if got := NextFor("reauth_required", c)[0].Command; got != "marquekey auth reauth --profile prod" {
		t.Errorf("reauth_required = %q", got)
	}
	if got := NextFor("incompatible_cli", c)[0].Command; got != "marquekey update --profile prod" {
		t.Errorf("incompatible_cli = %q", got)
	}
	apiKey := NextContext{Name: "marquekey", Prefix: "MARQUEKEY_", Profile: "api.acme.dev", CredentialKind: "api_key"}
	if got := NextFor("credential_revoked", apiKey)[0].Command; got != "marquekey auth login --profile api.acme.dev" {
		t.Errorf("credential_revoked = %q", got)
	}
	if got := NextFor("session_required", apiKey)[0].Command; got != "marquekey auth login --browser --profile api.acme.dev" {
		t.Errorf("session_required = %q", got)
	}
}

func TestWithoutAProfileTheNextCommandNamesTheVariable(t *testing.T) {
	c := NextContext{Name: "marquekey", Prefix: "MARQUEKEY_", FromEnvToken: true, Origin: "https://api.acme.dev"}
	next := NextFor("session_required", c)[0]
	if next.Command != "export MARQUEKEY_TOKEN=<api key with sensitive actions>" {
		t.Errorf("command = %q", next.Command)
	}
	if next.Reason != "use an API key with sensitive actions, created at https://api.acme.dev/api-keys" {
		t.Errorf("reason = %q", next.Reason)
	}
}

func TestRetryCommandsKeepTheContextFlags(t *testing.T) {
	c := NextContext{Name: "marquekey", ContextFlags: []string{"--mode", "test"}}
	if got := c.Retry("api", "products", "list"); got != "marquekey api products list --mode test" {
		t.Errorf("retry = %q", got)
	}
}
