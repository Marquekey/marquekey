package output

import "strings"

type NextContext struct {
	Name           string
	Prefix         string
	Profile        string
	CredentialKind string
	FromEnvToken   bool
	Origin         string
	ContextFlags   []string
}

func (c NextContext) Command(args ...string) string {
	return strings.Join(append([]string{c.Name}, args...), " ")
}

func (c NextContext) WithProfile(args ...string) string {
	if c.Profile == "" {
		return c.Command(args...)
	}
	return c.Command(append(args, "--profile", c.Profile)...)
}

func (c NextContext) Retry(args ...string) string {
	return c.Command(append(args, c.ContextFlags...)...)
}

func (c NextContext) APIKeysPage() string {
	if c.Origin == "" {
		return "the API keys page of the dashboard"
	}
	return c.Origin + "/api-keys"
}

func (c NextContext) signIn(browser bool) []Next {
	if c.FromEnvToken {
		return []Next{{
			Command: "export " + c.Prefix + "TOKEN=<api key>",
			Reason:  "create a new API key at " + c.APIKeysPage(),
		}}
	}
	if browser || c.CredentialKind == "cli_session" {
		return []Next{{Command: c.WithProfile("auth", "login", "--browser"), Reason: "sign in again"}}
	}
	return []Next{{Command: c.WithProfile("auth", "login"), Reason: "sign in again"}}
}

func NextFor(code string, c NextContext) []Next {
	switch code {
	case "credential_missing":
		return []Next{{Command: c.WithProfile("auth", "login"), Reason: "sign in to the instance"}}
	case "credential_invalid", "credential_expired", "credential_revoked", "unauthenticated":
		return c.signIn(false)
	case "session_required":
		if c.FromEnvToken {
			return []Next{{
				Command: "export " + c.Prefix + "TOKEN=<api key with sensitive actions>",
				Reason:  "use an API key with sensitive actions, created at " + c.APIKeysPage(),
			}}
		}
		return c.signIn(true)
	case "reauth_required":
		return []Next{{Command: c.WithProfile("auth", "reauth"), Reason: "confirm it is you, then retry the command"}}
	case "incompatible_cli", "incompatible_server":
		return []Next{{Command: c.WithProfile("update"), Reason: "install the newest version this instance supports"}}
	}
	return []Next{}
}
