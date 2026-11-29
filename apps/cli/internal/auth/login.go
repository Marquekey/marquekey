package auth

import (
	"context"
	"io"
	"net/url"
	"strconv"
	"strings"

	"github.com/marquekey/marquekey/apps/cli/internal/api"
	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/brand"
	"github.com/marquekey/marquekey/apps/cli/internal/output"
	"github.com/marquekey/marquekey/apps/cli/internal/profiles"

	"github.com/spf13/cobra"
)

type loginOptions struct {
	url        string
	tokenStdin bool
	browser    bool
	live       bool
}

var AfterLogin func(a *app.App)

var tokenPrefixes = []string{"mk_sk_test_", "mk_sk_live_", "mk_cs_"}

func LoginCommand(a *app.App) *cobra.Command {
	options := loginOptions{}
	command := &cobra.Command{
		Use:   "login",
		Short: "Sign in to a server, test the connection and save a profile",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			return login(cmd.Context(), a, options)
		},
	}
	command.Flags().StringVar(&options.url, "url", "", "URL of the server")
	command.Flags().BoolVar(&options.tokenStdin, "token-stdin", false, "read the API key from stdin")
	command.Flags().BoolVar(&options.browser, "browser", false, "sign in with your browser instead of an API key")
	command.Flags().BoolVar(&options.live, "live", false, "ask the browser sign-in for live mode too (shorter session)")
	command.MarkFlagsMutuallyExclusive("browser", "token-stdin")
	return command
}

func hostOf(origin string) string {
	parsed, _ := url.Parse(origin)
	return parsed.Host
}

func tokenPrefixOf(token string) string {
	for _, prefix := range tokenPrefixes {
		if strings.HasPrefix(token, prefix) {
			return prefix
		}
	}
	return ""
}

func credentialLabel(profile *profiles.Profile) string {
	if profile.Credential.Kind == profiles.CredentialCLISession {
		return "CLI session"
	}
	return "API key " + profile.Credential.Prefix
}

func requestedMode(options loginOptions) string {
	if options.live {
		return "live"
	}
	return "test"
}

func readToken(ctx context.Context, a *app.App, options loginOptions, client *api.Client) (string, error) {
	if options.browser {
		return BrowserLogin(ctx, a, client, requestedMode(options))
	}
	if options.tokenStdin {
		data, err := io.ReadAll(io.LimitReader(a.Stdin, 4096))
		if err != nil {
			return "", output.Internal(err)
		}
		return strings.TrimSpace(string(data)), nil
	}
	token, err := a.AskSecret("Paste an API key (mk_sk_test_... or mk_sk_live_...), or press Enter to sign in with your browser:", output.Next{
		Command: a.Name + " auth login --url " + client.Origin + " --browser",
		Reason:  "sign in with your browser; the code to approve is printed first",
	}, output.Next{
		Command: a.Name + " auth login --url " + client.Origin + " --token-stdin",
		Reason:  "or pass an API key on stdin",
	})
	if err != nil || token != "" {
		return token, err
	}
	return BrowserLogin(ctx, a, client, requestedMode(options))
}

func (c *Check) reachWithFingerprint(ctx context.Context, a *app.App) error {
	step, err := c.Reach(ctx)
	PrintStep(a, step)
	typed, ok := output.As[*output.Error](err)
	if !ok || typed.Code != "tls_untrusted" || typed.Fingerprint == "" || !a.CanPrompt() {
		return err
	}
	a.Out.Notice("The certificate key of %s is %s", hostOf(c.Client.Origin), typed.Fingerprint)
	matches, err := a.Confirm("Does it match the fingerprint the installer printed?", false)
	if err != nil || !matches {
		return typed
	}
	c.Client.Fingerprint = typed.Fingerprint
	c.Steps = nil
	step, err = c.Reach(ctx)
	PrintStep(a, step)
	return err
}

func login(ctx context.Context, a *app.App, options loginOptions) error {
	local, err := Open(a)
	if err != nil {
		return err
	}
	name := a.Flags.Profile
	existing := local.Config.Profiles[name]
	origin := options.url
	if origin == "" && existing != nil {
		origin = existing.URL
	}
	if origin == "" {
		origin, err = a.Ask("URL of the server:", output.Next{
			Command: a.Name + " auth login --url <url> --token-stdin",
			Reason:  "pass the URL and the API key without a terminal",
		}, output.Next{
			Command: a.Name + " auth login --url <url> --browser",
			Reason:  "or sign in with your browser",
		})
		if err != nil {
			return err
		}
	}
	origin, changed, err := api.NormalizeURL(origin)
	if err != nil {
		return err
	}
	if changed {
		a.Out.Notice("Using %s", origin)
	}
	isDefaultName := name == ""
	if isDefaultName {
		name = hostOf(origin)
		existing = local.Config.Profiles[name]
	}
	if isDefaultName && existing != nil && !a.CanPrompt() {
		return &output.Error{
			Code:    "profile_exists",
			Message: "a profile named " + name + " already exists (" + credentialLabel(existing) + ")",
			Next:    []output.Next{{Command: a.Name + " auth login --url " + origin + " --profile <name>", Reason: "save it with another name, or use --profile " + name + " to replace it"}},
		}
	}
	client, err := api.NewClient(origin, "", brand.UserAgent(a.Version))
	if err != nil {
		return err
	}
	if existing != nil && existing.URL == origin {
		client.Fingerprint = existing.TLSFingerprint
	}
	if fingerprint := a.Env("TLS_FINGERPRINT"); fingerprint != "" {
		client.Fingerprint = fingerprint
	}
	if a.Flags.Debug {
		client.Debug = a.Stderr
	}
	check := &Check{App: a, Client: client}
	if err := check.reachWithFingerprint(ctx, a); err != nil {
		return err
	}
	step, err := check.Instance(ctx)
	PrintStep(a, step)
	if err != nil && check.Incompatible != "cli" {
		return err
	}
	token, err := readToken(ctx, a, options, client)
	if err != nil {
		return err
	}
	if token == "" {
		return output.Fail("credential_missing", "no API key was entered")
	}
	if tokenPrefixOf(token) == "" {
		return &output.Error{
			Code:    "credential_invalid",
			Message: "that is not a Marquekey API key; keys start with mk_sk_test_ or mk_sk_live_",
			Next:    []output.Next{{Command: a.Name + " auth login --url " + origin + " --browser", Reason: "or sign in with your browser"}},
		}
	}
	if options.live && KindOf(token) == profiles.CredentialAPIKey {
		a.Out.Warn("live_ignored", "--live only applies to the browser sign-in; the mode of an API key is in its prefix")
	}
	client.Token = token
	step, err = check.Token(ctx)
	PrintStep(a, step)
	if err != nil && check.Incompatible != "server" {
		return err
	}
	if check.Credential != nil {
		step, _ = check.Access(ctx)
		PrintStep(a, step)
	}
	if isDefaultName && existing != nil {
		replace, err := a.Confirm("Profile "+name+" exists ("+credentialLabel(existing)+"). Replace it?", false)
		if err != nil {
			return err
		}
		if !replace {
			name = alternativeName(local, name, check)
			a.Out.Notice("Saving it as %s", name)
		}
	}
	return save(a, local, check, name, token)
}

func alternativeName(local *Local, name string, check *Check) string {
	base := name
	if check.Credential != nil && check.Credential.Vendor.Slug != "" {
		base = name + "-" + check.Credential.Vendor.Slug
	}
	candidate := base
	for index := 2; local.Config.Profiles[candidate] != nil; index++ {
		candidate = base + "-" + strconv.Itoa(index)
	}
	return candidate
}

func save(a *app.App, local *Local, check *Check, name string, token string) error {
	previous := local.Config.Profiles[name]
	storage, err := local.Credentials.Save(name, token)
	if err != nil {
		return err
	}
	if previous != nil && previous.Credential.Storage != storage {
		_ = local.Credentials.Delete(name, previous.Credential.Storage)
	}
	var incompatible *string
	if check.Incompatible != "" {
		incompatible = &check.Incompatible
	}
	profile := &profiles.Profile{
		URL:            check.Client.Origin,
		Credential:     profiles.Credential{Kind: KindOf(token), Storage: storage, Prefix: tokenPrefixOf(token)},
		TLSFingerprint: check.Client.Fingerprint,
		Incompatible:   incompatible,
		CreatedAt:      a.Now().UTC(),
	}
	if previous != nil && previous.URL == profile.URL {
		profile.Product = previous.Product
		profile.Mode = previous.Mode
	}
	local.Config.Profiles[name] = profile
	local.Config.Current = name
	if err := local.Store.Save(local.Config); err != nil {
		return err
	}
	if check.Credential != nil {
		local.Store.CachePut(profiles.CacheKey("server", "profile", name), a.Now(), check.Credential.ServerVersion)
	}
	where := "in the keychain"
	if storage == profiles.StorageFile {
		where = "in " + local.Credentials.path()
		a.Out.Warn("credentials_in_file", "the token is saved "+where+", readable only by you, because this computer has no keychain")
	}
	a.Out.Notice("Signed in to %s. Saved profile %q (token %s). It is now the active profile.", profile.URL, name, where)
	if incompatible != nil {
		return &output.Error{
			Code:    "incompatible_" + *incompatible,
			Message: "the profile is saved, but this CLI and the server need another version: run update",
			Next:    output.NextFor("incompatible_"+*incompatible, output.NextContext{Name: a.Name, Profile: name}),
		}
	}
	if AfterLogin != nil {
		AfterLogin(a)
	}
	a.Out.Result(output.LoginResult{
		Profile:    name,
		URL:        profile.URL,
		Product:    profile.Product,
		Mode:       profile.Mode,
		Credential: profile.Credential.Kind,
		Storage:    storage,
		Steps:      check.Steps,
	})
	return nil
}
