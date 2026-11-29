package auth

import (
	"runtime"
	"strings"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/api"
	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/brand"
	"github.com/marquekey/marquekey/apps/cli/internal/output"
	"github.com/marquekey/marquekey/apps/cli/internal/profiles"
)

const (
	SourceFlag   = "flag"
	SourceEnv    = "env"
	SourceLink   = "link"
	SourceActive = "active"
)

type Local struct {
	Store       profiles.Store
	Credentials Credentials
	Config      *profiles.Config
}

type Target struct {
	Origin        string
	Token         string
	Profile       string
	ProfileSource string
	Credential    string
	Fingerprint   string
	FromEnvToken  bool
	Settings      *profiles.Profile
}

func Open(a *app.App) (*Local, error) {
	store, err := profiles.Locate(a.Name, a.Getenv, runtime.GOOS)
	if err != nil {
		return nil, err
	}
	config, err := store.Load()
	if err != nil {
		return nil, err
	}
	return &Local{
		Store:       store,
		Config:      config,
		Credentials: Credentials{Service: a.Name, Prefix: a.Prefix, Store: store, Keyring: DefaultKeyring, Timeout: 3 * time.Second},
	}, nil
}

func KindOf(token string) string {
	if strings.HasPrefix(token, "mk_cs_") {
		return profiles.CredentialCLISession
	}
	return profiles.CredentialAPIKey
}

func (l *Local) missing(a *app.App, origin string) *output.Error {
	login := a.Name + " auth login"
	if origin != "" {
		login += " --url " + origin
	}
	next := []output.Next{{Command: login, Reason: "sign in to the instance"}}
	if origin != "" {
		next = append(next, output.Next{Command: "export " + a.Prefix + "TOKEN=<api key>", Reason: "or use an API key of " + origin})
	}
	return &output.Error{Code: "credential_missing", Message: "no credential for this instance; sign in first", Next: next}
}

func (l *Local) pick(a *app.App, folderProfile string) (string, string, *Target, error) {
	envURL, envToken, envProfile := a.Env("URL"), a.Env("TOKEN"), a.Env("PROFILE")
	if a.Flags.Profile != "" {
		return a.Flags.Profile, SourceFlag, nil, nil
	}
	if envProfile != "" {
		return envProfile, SourceEnv, nil, nil
	}
	if envToken != "" && envURL == "" {
		return "", "", nil, &output.Error{
			Code:    "credential_missing",
			Message: a.Prefix + "TOKEN is set without " + a.Prefix + "URL; the token is not sent anywhere until you say which instance issued it",
			Next:    []output.Next{{Command: "export " + a.Prefix + "URL=<url of the instance>", Reason: "the instance that issued " + a.Prefix + "TOKEN"}},
		}
	}
	if envURL != "" {
		origin, _, err := api.NormalizeURL(envURL)
		if err != nil {
			return "", "", nil, err
		}
		if envToken != "" {
			return "", SourceEnv, &Target{Origin: origin, Token: envToken, ProfileSource: SourceEnv, Credential: KindOf(envToken), FromEnvToken: true}, nil
		}
		name, _ := l.Config.ByURL(origin)
		if name == "" {
			return "", "", nil, l.missing(a, origin)
		}
		return name, SourceEnv, nil, nil
	}
	if folderProfile != "" && l.Config.Profiles[folderProfile] != nil {
		return folderProfile, SourceLink, nil, nil
	}
	if folderProfile != "" {
		a.Out.Warn("linked_profile_missing", "the profile "+folderProfile+" linked to this folder no longer exists; using the active profile")
	}
	if l.Config.Current != "" {
		return l.Config.Current, SourceActive, nil, nil
	}
	return "", "", nil, l.missing(a, "")
}

func (t *Target) ContextKey() string {
	if t.Profile != "" {
		return t.Profile
	}
	return t.Origin
}

func (l *Local) Resolve(a *app.App, folderProfile string) (*Target, error) {
	name, source, target, err := l.pick(a, folderProfile)
	if err != nil {
		return nil, err
	}
	if target == nil {
		profile := l.Config.Profiles[name]
		if profile == nil {
			return nil, &output.Error{
				Code:       "credential_missing",
				Message:    "there is no profile named " + name,
				Candidates: l.Config.Names(),
				Next:       []output.Next{{Command: a.Name + " auth login --profile " + name, Reason: "create it"}},
			}
		}
		token, err := l.Credentials.Load(name, profile.Credential.Storage)
		if err != nil {
			typed := output.Internal(err)
			typed.Next = append(typed.Next, output.Next{Command: a.Name + " auth login --profile " + name, Reason: "sign in again"})
			return nil, typed
		}
		target = &Target{
			Origin:        profile.URL,
			Token:         token,
			Profile:       name,
			ProfileSource: source,
			Credential:    profile.Credential.Kind,
			Fingerprint:   profile.TLSFingerprint,
			Settings:      profile,
		}
	}
	if fingerprint := a.Env("TLS_FINGERPRINT"); fingerprint != "" {
		target.Fingerprint = fingerprint
	}
	return target, nil
}

func (t *Target) Client(a *app.App) (*api.Client, error) {
	userAgent := a.UserAgent
	if userAgent == "" {
		userAgent = brand.UserAgent(a.Version)
	}
	client, err := api.NewClient(t.Origin, t.Token, userAgent)
	if err != nil {
		return nil, err
	}
	client.Fingerprint = t.Fingerprint
	if a.Flags.Debug {
		client.Debug = a.Stderr
	}
	return client, nil
}

func (t *Target) NextContext(a *app.App) output.NextContext {
	next := a.NextContext()
	next.Profile = t.Profile
	next.CredentialKind = t.Credential
	next.FromEnvToken = t.FromEnvToken
	next.Origin = t.Origin
	return next
}

func (t *Target) OutputContext() *output.Context {
	return &output.Context{Instance: t.Origin, Profile: t.Profile, ProfileSource: t.ProfileSource}
}
