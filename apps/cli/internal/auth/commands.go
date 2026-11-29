package auth

import (
	"context"
	"net/http"

	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/output"
	"github.com/marquekey/marquekey/apps/cli/internal/profiles"

	"github.com/spf13/cobra"
)

func Command(a *app.App) *cobra.Command {
	command := &cobra.Command{Use: "auth", Short: "Sign in, switch profiles and sign out"}
	command.AddCommand(LoginCommand(a), statusCommand(a), useCommand(a), reauthCommand(a), logoutCommand(a))
	return command
}

func summaries(local *Local) []output.ProfileSummary {
	list := []output.ProfileSummary{}
	for _, name := range local.Config.Names() {
		profile := local.Config.Profiles[name]
		list = append(list, output.ProfileSummary{
			Name:         name,
			URL:          profile.URL,
			Product:      profile.Product,
			Mode:         profile.Mode,
			Credential:   profile.Credential.Kind,
			Storage:      profile.Credential.Storage,
			IsActive:     name == local.Config.Current,
			Incompatible: profile.Incompatible,
		})
	}
	return list
}

func statusCommand(a *app.App) *cobra.Command {
	return &cobra.Command{
		Use:   "status",
		Short: "Test the credential in use and list the profiles",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			return status(cmd.Context(), a)
		},
	}
}

func status(ctx context.Context, a *app.App) error {
	local, err := Open(a)
	if err != nil {
		return err
	}
	target, err := local.Resolve(a, "")
	if err != nil {
		return err
	}
	a.Out.Context = target.OutputContext()
	client, err := target.Client(a)
	if err != nil {
		return err
	}
	check := &Check{App: a, Client: client}
	failure := runSteps(ctx, a, check)
	for _, profile := range summaries(local) {
		marker := " "
		if profile.IsActive {
			marker = "*"
		}
		a.Out.Human("%s %-30s %s (%s)", marker, profile.Name, profile.URL, profile.Credential)
	}
	if failure != nil {
		typed := output.Internal(failure)
		for _, step := range check.Steps {
			typed.Issues = append(typed.Issues, step)
		}
		if len(typed.Next) == 0 {
			typed.Next = output.NextFor(typed.Code, target.NextContext(a))
		}
		return typed
	}
	a.Out.Result(output.StatusResult{Steps: check.Steps, Profiles: summaries(local)})
	return nil
}

func runSteps(ctx context.Context, a *app.App, check *Check) error {
	steps := []func(context.Context) (output.CheckStep, error){check.Reach, check.Instance, check.Token, check.Access}
	var first error
	for _, run := range steps {
		step, err := run(ctx)
		PrintStep(a, step)
		if err == nil {
			continue
		}
		if first == nil {
			first = err
		}
		if check.Incompatible == "" {
			return first
		}
	}
	return first
}

func useCommand(a *app.App) *cobra.Command {
	return &cobra.Command{
		Use:   "use <profile>",
		Short: "Make a profile the active one",
		Args:  cobra.ExactArgs(1),
		ValidArgsFunction: func(*cobra.Command, []string, string) ([]cobra.Completion, cobra.ShellCompDirective) {
			local, err := Open(a)
			if err != nil {
				return nil, cobra.ShellCompDirectiveNoFileComp
			}
			return local.Config.Names(), cobra.ShellCompDirectiveNoFileComp
		},
		RunE: func(_ *cobra.Command, args []string) error {
			return use(a, args[0])
		},
	}
}

func use(a *app.App, name string) error {
	local, err := Open(a)
	if err != nil {
		return err
	}
	profile := local.Config.Profiles[name]
	if profile == nil {
		return &output.Error{Code: "invalid_flag", Message: "there is no profile named " + name, Candidates: local.Config.Names()}
	}
	local.Config.Current = name
	if err := local.Store.Save(local.Config); err != nil {
		return err
	}
	a.Out.Notice("%s is now the active profile (%s)", name, profile.URL)
	a.Out.Result(output.UseResult{Profile: name, Product: profile.Product, Mode: profile.Mode})
	return nil
}

func logoutCommand(a *app.App) *cobra.Command {
	var all, yes bool
	command := &cobra.Command{
		Use:   "logout",
		Short: "Close the CLI session and remove the credential and the profile from this computer",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			return logout(cmd.Context(), a, all, yes)
		},
	}
	command.Flags().BoolVar(&all, "all", false, "sign out of every profile")
	command.Flags().BoolVar(&yes, "yes", false, "do not ask for confirmation")
	return command
}

func signOutRemote(ctx context.Context, a *app.App, local *Local, name string, profile *profiles.Profile) {
	token, err := local.Credentials.Load(name, profile.Credential.Storage)
	if err != nil {
		return
	}
	target := &Target{Origin: profile.URL, Token: token, Profile: name, Credential: profile.Credential.Kind, Fingerprint: profile.TLSFingerprint}
	client, err := target.Client(a)
	if err == nil {
		err = client.JSON(ctx, http.MethodDelete, "/v1/credentials/current", nil, nil)
	}
	if typed, ok := output.As[*output.Error](err); ok && typed.Status == http.StatusUnauthorized {
		return
	}
	if err != nil {
		a.Out.Warn("cli_session_still_open", "could not close the CLI session of "+name+" on the server; it stays open until it expires or you revoke it in Profile and security")
	}
}

func logout(ctx context.Context, a *app.App, all bool, yes bool) error {
	local, err := Open(a)
	if err != nil {
		return err
	}
	names := []string{a.Flags.Profile}
	if names[0] == "" {
		names[0] = local.Config.Current
	}
	if all {
		names = local.Config.Names()
	}
	if all && !yes {
		confirmed, err := a.Confirm("Sign out of every profile on this computer?", false, output.Next{Command: a.Name + " auth logout --all --yes"})
		if err != nil {
			return err
		}
		if !confirmed {
			return output.Fail("canceled", "nothing was removed")
		}
	}
	removed := []string{}
	for _, name := range names {
		profile := local.Config.Profiles[name]
		if profile == nil {
			continue
		}
		if profile.Credential.Kind == profiles.CredentialCLISession {
			signOutRemote(ctx, a, local, name, profile)
		}
		if err := local.Credentials.Delete(name, profile.Credential.Storage); err != nil {
			return err
		}
		if profile.Credential.Kind == profiles.CredentialAPIKey {
			a.Out.Warn("api_key_still_valid", "the API key of "+name+" stays valid until it expires; revoke it in the dashboard")
		}
		delete(local.Config.Profiles, name)
		if local.Config.Current == name {
			local.Config.Current = ""
		}
		removed = append(removed, name)
	}
	if len(removed) == 0 {
		return &output.Error{Code: "credential_missing", Message: "there is no profile to sign out of", Candidates: local.Config.Names()}
	}
	if err := local.Store.Save(local.Config); err != nil {
		return err
	}
	a.Out.Notice("Signed out of %v", removed)
	a.Out.Result(output.LogoutResult{Profiles: removed})
	return nil
}
