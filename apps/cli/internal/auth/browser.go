package auth

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"runtime"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/api"
	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/brand"
	"github.com/marquekey/marquekey/apps/cli/internal/output"
)

const CLILoginPath = "/dashboard/cli-login"

var OpenBrowser = func(target string) error {
	switch runtime.GOOS {
	case "darwin":
		return exec.Command("open", target).Start()
	case "windows":
		return exec.Command("rundll32", "url.dll,FileProtocolHandler", target).Start()
	}
	return exec.Command("xdg-open", target).Start()
}

var PollInterval = func(seconds int) time.Duration {
	return time.Duration(seconds) * time.Second
}

func SafeBrowserURL(origin string, candidate string, fallbackPath string) string {
	parsed, err := url.Parse(candidate)
	isSameOrigin := err == nil && parsed.Scheme+"://"+parsed.Host == origin
	isSecure := err == nil && (parsed.Scheme == "https" || (parsed.Scheme == "http" && api.IsLoopback(parsed.Hostname())))
	if isSameOrigin && isSecure {
		return candidate
	}
	return origin + fallbackPath
}

func newLoginSecret() string {
	bytes := make([]byte, 32)
	_, _ = rand.Read(bytes)
	return "mk_cld_" + base64.RawURLEncoding.EncodeToString(bytes)
}

type startedLogin struct {
	UserCode        string `json:"userCode"`
	VerificationURL string `json:"verificationUrl"`
	RequestedMode   string `json:"requestedMode"`
	ExpiresAt       string `json:"expiresAt"`
	IntervalSeconds int    `json:"intervalSeconds"`
}

func sleep(ctx context.Context, wait time.Duration) error {
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return &output.Error{Code: "interrupted", Message: "interrupted"}
	case <-timer.C:
		return nil
	}
}

func BrowserLogin(ctx context.Context, a *app.App, client *api.Client, requestedMode string) (string, error) {
	device := *client
	device.Token = newLoginSecret()
	device.Mode = ""
	hostname, _ := os.Hostname()
	report := map[string]string{
		"clientName":    brand.Name,
		"clientVersion": a.Version,
		"hostname":      hostname,
		"os":            runtime.GOOS,
		"arch":          runtime.GOARCH,
		"requestedMode": requestedMode,
	}
	var login startedLogin
	if err := device.JSON(ctx, http.MethodPost, "/v1/cli-logins", report, &login); err != nil {
		return "", err
	}
	page := SafeBrowserURL(client.Origin, login.VerificationURL, CLILoginPath)
	a.Out.Event(map[string]any{"type": "cli_login", "userCode": login.UserCode, "verificationUrl": page, "requestedMode": login.RequestedMode, "expiresAt": login.ExpiresAt})
	a.Out.Notice("Open %s and enter %s", page, login.UserCode)
	if login.RequestedMode == "live" {
		a.Out.Notice("This asks for live mode: the dashboard confirms it is you before approving.")
	}
	if a.StdoutTTY || a.StderrTTY {
		_ = OpenBrowser(page)
	}
	interval := max(login.IntervalSeconds, 1)
	expiresAt, hasExpiry := time.Time{}, false
	if parsed, err := time.Parse(time.RFC3339, login.ExpiresAt); err == nil {
		expiresAt, hasExpiry = parsed, true
	}
	for {
		if hasExpiry && a.Now().After(expiresAt) {
			return "", &output.Error{Code: string(output.CodeCLILoginExpired), Message: "the sign-in request expired before it was approved"}
		}
		if err := sleep(ctx, PollInterval(interval)); err != nil {
			return "", err
		}
		var answer struct {
			Status string `json:"status"`
			Token  string `json:"token"`
		}
		err := device.Call(ctx, api.Request{Method: http.MethodPost, Path: "/v1/cli-logins/token", Body: map[string]string{}}, &answer)
		if typed, ok := output.As[*output.Error](err); ok && typed.Code == "slow_down" {
			interval = max(interval+2, typed.RetryAfter)
			continue
		}
		if err != nil {
			return "", err
		}
		if answer.Status == "approved" && answer.Token != "" {
			return answer.Token, nil
		}
	}
}
