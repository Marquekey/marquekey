package auth

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/api"
	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/brand"
	"github.com/marquekey/marquekey/apps/cli/internal/output"
	"github.com/marquekey/marquekey/apps/cli/internal/profiles"
)

type Folder struct {
	Profile string
}

type Connection struct {
	App    *app.App
	Local  *Local
	Target *Target
	Client *api.Client

	dailyMode string
	mode      string
}

type dailyCheck struct {
	Mode              string    `json:"mode,omitempty"`
	MinimumCliVersion string    `json:"minimumCliVersion"`
	ServerVersion     string    `json:"serverVersion"`
	ExpiresAt         time.Time `json:"expiresAt"`
}

func (t *Target) cacheKey(kind string) string {
	if t.Profile != "" {
		return profiles.CacheKey(kind, "profile", t.Profile)
	}
	return profiles.CacheKey(kind, "origin", t.Origin)
}

func incompatibleCLI(a *app.App, target *Target) *output.Error {
	return &output.Error{
		Code:    string(output.CodeIncompatibleCLI),
		Message: "this CLI is older than the instance accepts",
		Next:    output.NextFor(string(output.CodeIncompatibleCLI), target.NextContext(a)),
	}
}

func incompatibleServer(a *app.App, target *Target) *output.Error {
	return &output.Error{
		Code:    string(output.CodeIncompatibleServer),
		Message: "the instance is older than this CLI needs",
		Next:    output.NextFor(string(output.CodeIncompatibleServer), target.NextContext(a)),
	}
}

func Connect(ctx context.Context, a *app.App, folder Folder) (*Connection, error) {
	local, err := Open(a)
	if err != nil {
		return nil, err
	}
	target, err := local.Resolve(a, folder.Profile)
	if err != nil {
		return nil, err
	}
	a.Out.Context = target.OutputContext()
	if target.Settings != nil && target.Settings.Incompatible != nil {
		if *target.Settings.Incompatible == profiles.IncompatibleServer {
			return nil, incompatibleServer(a, target)
		}
		return nil, incompatibleCLI(a, target)
	}
	client, err := target.Client(a)
	if err != nil {
		return nil, err
	}
	connection := &Connection{App: a, Local: local, Target: target, Client: client}
	if err := connection.daily(ctx); err != nil {
		return nil, err
	}
	connection.noticeNewVersion(ctx)
	return connection, nil
}

func (c *Connection) noticeNewVersion(ctx context.Context) {
	a := c.App
	if !a.StderrTTY || a.Out.JSON || brand.IsDevelopment(a.Version) {
		return
	}
	key := c.Target.cacheKey("update-notice")
	var seen string
	if c.Local.Store.CacheGet(key, 24*time.Hour, a.Now(), &seen) {
		return
	}
	c.Local.Store.CachePut(key, a.Now(), a.Version)
	quick, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	var found struct {
		Latest *struct {
			Version string `json:"version"`
		} `json:"latest"`
	}
	if c.Client.JSON(quick, http.MethodGet, "/v1/cli/update", nil, &found) != nil || found.Latest == nil {
		return
	}
	if brand.CompareVersions(found.Latest.Version, a.Version) > 0 {
		a.Out.Notice("%s %s is available (you have %s): %s update", a.Name, found.Latest.Version, a.Version, a.Name)
	}
}

func isMissingRoute(err error) bool {
	typed, ok := output.As[*output.Error](err)
	return ok && typed.Status == http.StatusNotFound
}

func (c *Connection) daily(ctx context.Context) error {
	now := c.App.Now()
	var check dailyCheck
	if !c.Local.Store.CacheGet(c.Target.cacheKey("daily"), 24*time.Hour, now, &check) {
		var cli CliInfo
		var credential CurrentCredential
		if err := c.Client.JSON(ctx, http.MethodGet, "/v1/credentials/current", nil, &credential); err != nil {
			if isMissingRoute(err) {
				return nil
			}
			return c.explain(err)
		}
		if err := c.Client.JSON(ctx, http.MethodGet, "/v1/cli", nil, &cli); err != nil {
			return nil
		}
		cachedMode := credential.Mode
		if c.Client.Mode != "" || c.App.Flags.Mode != "" {
			cachedMode = ""
		}
		check = dailyCheck{Mode: cachedMode, MinimumCliVersion: cli.MinimumCliVersion, ServerVersion: credential.ServerVersion, ExpiresAt: credential.ExpiresAt()}
		c.Local.Store.CachePut(c.Target.cacheKey("daily"), now, check)
		c.Local.Store.CachePut(c.Target.cacheKey("server"), now, check.ServerVersion)
	}
	c.dailyMode = check.Mode
	isDevelopment := brand.IsDevelopment(c.App.Version) || brand.IsDevelopment(check.ServerVersion)
	if isDevelopment && !brand.IsDevelopment(c.App.Version) {
		c.App.Out.Warn("development_server", "the instance runs a development version; versions are not checked")
	}
	if !isDevelopment && !brand.IsDevelopment(check.MinimumCliVersion) && brand.CompareVersions(c.App.Version, check.MinimumCliVersion) < 0 {
		return incompatibleCLI(c.App, c.Target)
	}
	if !isDevelopment && brand.CompareVersions(check.ServerVersion, brand.MinimumServerVersion) < 0 {
		return incompatibleServer(c.App, c.Target)
	}
	days := int(check.ExpiresAt.Sub(now).Hours() / 24)
	if !check.ExpiresAt.IsZero() && days <= 14 {
		c.App.Out.Warn("credential_expiring", "the credential expires "+check.ExpiresAt.Format("2006-01-02")+"; create a new one before then")
	}
	return nil
}

func (c *Connection) explain(err error) error {
	typed, ok := output.As[*output.Error](err)
	if !ok {
		return err
	}
	if typed.Code == "unauthenticated" {
		var credential CurrentCredential
		if reason := c.Client.JSON(context.Background(), http.MethodGet, "/v1/credentials/current", nil, &credential); reason != nil {
			if better, ok := output.As[*output.Error](reason); ok && better.Code != "unauthenticated" {
				typed = better
			}
		}
	}
	if typed.Code == "route_not_found" {
		var server string
		if c.Local.Store.CacheGet(c.Target.cacheKey("server"), 30*24*time.Hour, c.App.Now(), &server) && !brand.IsDevelopment(server) && brand.CompareVersions(server, c.App.Version) < 0 {
			typed = &output.Error{Code: "incompatible_server", Message: "the instance runs " + server + ", which does not have this operation yet", Status: typed.Status}
		}
	}
	if !hasCommand(typed.Next) {
		typed.Next = append(output.NextFor(typed.Code, c.Target.NextContext(c.App)), typed.Next...)
	}
	return typed
}

func hasCommand(next []output.Next) bool {
	for _, item := range next {
		if item.Command != "" {
			return true
		}
	}
	return false
}

func (c *Connection) retryAfterReauth(ctx context.Context, err error, again func() error) error {
	typed, ok := output.As[*output.Error](err)
	canAsk := c.Target.Credential == profiles.CredentialCLISession && c.App.CanPrompt()
	if !ok || typed.Code != "reauth_required" || !canAsk {
		return c.explain(err)
	}
	if err := Reauthenticate(ctx, c.App, c.Client, true); err != nil {
		return c.explain(err)
	}
	return c.explain(again())
}

func (c *Connection) Call(ctx context.Context, request api.Request, out any) error {
	err := c.Client.Call(ctx, request, out)
	if err == nil {
		return nil
	}
	return c.retryAfterReauth(ctx, err, func() error { return c.Client.Call(ctx, request, out) })
}

func (c *Connection) JSON(ctx context.Context, method string, path string, body any, out any) error {
	err := c.Client.JSON(ctx, method, path, body, out)
	if err == nil {
		return nil
	}
	return c.retryAfterReauth(ctx, err, func() error { return c.Client.JSON(ctx, method, path, body, out) })
}

func (c *Connection) Stream(ctx context.Context, path string, query url.Values, lastID string, onEvent func(api.Event) error) (string, error) {
	id, err := c.Client.Stream(ctx, path, query, lastID, onEvent)
	if err == nil || errors.Is(err, io.EOF) {
		return id, err
	}
	return id, c.explain(err)
}
