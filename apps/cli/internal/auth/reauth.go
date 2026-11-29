package auth

import (
	"context"
	"net/http"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/api"
	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/output"

	"github.com/spf13/cobra"
)

var ReauthTimeout = 5 * time.Minute

func reauthDenied() *output.Error {
	return &output.Error{Code: "reauth_required", Message: "the confirmation was denied or expired; confirm it is you again"}
}

func Reauthenticate(ctx context.Context, a *app.App, client *api.Client, interactive bool) error {
	var credential CurrentCredential
	if err := client.JSON(ctx, http.MethodGet, "/v1/credentials/current", nil, &credential); err != nil {
		return err
	}
	if interactive && credential.Session != nil && credential.Session.EmailLogin {
		password, err := a.AskSecret("Password for " + credential.User.Email + " (or press Enter to confirm in your browser):")
		if err != nil {
			return err
		}
		if password != "" {
			return client.JSON(ctx, http.MethodPost, "/v1/sessions/reauthenticate", map[string]string{"password": password}, nil)
		}
	}
	before := time.Time{}
	if credential.Session != nil && credential.Session.ReauthenticatedAt != nil {
		before = *credential.Session.ReauthenticatedAt
	}
	var request struct {
		ID              string `json:"id"`
		ConfirmationURL string `json:"confirmationUrl"`
		ExpiresAt       string `json:"expiresAt"`
		IntervalSeconds int    `json:"intervalSeconds"`
	}
	if err := client.JSON(ctx, http.MethodPost, "/v1/credentials/current/reauth-requests", map[string]string{}, &request); err != nil {
		return err
	}
	page := SafeBrowserURL(client.Origin, request.ConfirmationURL, "/dashboard/cli-reauth/"+request.ID)
	a.Out.Event(map[string]any{"type": "cli_reauth", "confirmationUrl": page, "expiresAt": request.ExpiresAt})
	a.Out.Notice("Open %s to confirm it is you", page)
	if a.StdoutTTY || a.StderrTTY {
		_ = OpenBrowser(page)
	}
	deadline := time.Now().Add(ReauthTimeout)
	for time.Now().Before(deadline) {
		if err := sleep(ctx, PollInterval(max(request.IntervalSeconds, 1))); err != nil {
			return err
		}
		var now CurrentCredential
		if err := client.JSON(ctx, http.MethodGet, "/v1/credentials/current", nil, &now); err != nil {
			return err
		}
		if now.Session == nil {
			return reauthDenied()
		}
		if now.Session.ReauthenticatedAt != nil && now.Session.ReauthenticatedAt.After(before) {
			return nil
		}
		if !now.Session.PendingReauth {
			return reauthDenied()
		}
	}
	return reauthDenied()
}

func reauthCommand(a *app.App) *cobra.Command {
	return &cobra.Command{
		Use:   "reauth",
		Short: "Confirm it is you in the CLI session of the profile, without running anything",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			conn, err := Connect(cmd.Context(), a, Folder{Profile: a.Flags.Profile})
			if err != nil {
				return err
			}
			var credential CurrentCredential
			if err := conn.JSON(cmd.Context(), http.MethodGet, "/v1/credentials/current", nil, &credential); err != nil {
				return err
			}
			if credential.Kind != KindCLISession {
				a.Out.Notice("API keys do not need reauthentication")
				a.Out.Result(map[string]string{"status": "not_needed"})
				return nil
			}
			if err := Reauthenticate(cmd.Context(), a, conn.Client, a.CanPrompt()); err != nil {
				return conn.explain(err)
			}
			a.Out.Notice("Confirmed. Retry the command within the reauthentication window.")
			a.Out.Result(map[string]string{"status": "reauthenticated"})
			return nil
		},
	}
}
