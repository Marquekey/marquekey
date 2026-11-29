package auth

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/api"
	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/brand"
	"github.com/marquekey/marquekey/apps/cli/internal/output"
)

const (
	StepOK      = "ok"
	StepFailed  = "failed"
	StepWarning = "warning"
)

type Check struct {
	App          *app.App
	Client       *api.Client
	Cli          CliInfo
	Credential   *CurrentCredential
	Incompatible string
	Steps        []output.CheckStep
}

func (c *Check) record(name string, started time.Time, detail string, err error) (output.CheckStep, error) {
	step := output.CheckStep{Name: name, Result: StepOK, Detail: detail, DurationMs: time.Since(started).Milliseconds()}
	if err != nil {
		typed := output.Internal(err)
		step.Result = StepFailed
		step.Code = typed.Code
		step.Detail = typed.Message
		step.Next = typed.Next
	}
	c.Steps = append(c.Steps, step)
	return step, err
}

func (c *Check) warnLast(code string) output.CheckStep {
	last := &c.Steps[len(c.Steps)-1]
	last.Result = StepWarning
	last.Code = code
	return *last
}

func (c *Check) Reach(ctx context.Context) (output.CheckStep, error) {
	started := time.Now()
	reach, err := c.Client.Reach(ctx)
	detail := strings.TrimPrefix(strings.TrimPrefix(c.Client.Origin, "https://"), "http://")
	switch {
	case reach.ThroughProxy:
		detail += ", through a proxy"
	case reach.IsTLS:
		days := int(time.Until(reach.CertExpires).Hours() / 24)
		detail += fmt.Sprintf(", TLS valid (expires in %d days), %d ms", days, reach.Duration.Milliseconds())
	default:
		detail += fmt.Sprintf(", plain http on loopback, %d ms", reach.Duration.Milliseconds())
	}
	return c.record("Reach", started, detail, err)
}

func (c *Check) Instance(ctx context.Context) (output.CheckStep, error) {
	started := time.Now()
	anonymous := *c.Client
	anonymous.Token = ""
	err := anonymous.JSON(ctx, http.MethodGet, "/v1/cli", nil, &c.Cli)
	if typed, ok := output.As[*output.Error](err); ok && typed.Location == "" && typed.Status == http.StatusNotFound {
		err = output.Fail("not_an_instance", "%s is not a Marquekey server, or one older than this CLI", c.Client.Origin)
	}
	if err == nil && c.Cli.API != "v1" {
		err = output.Fail("not_an_instance", "%s is not a Marquekey server of a version this CLI knows", c.Client.Origin)
	}
	if err != nil {
		return c.record("Instance", started, "", err)
	}
	isDevelopment := brand.IsDevelopment(c.App.Version) || brand.IsDevelopment(c.Cli.MinimumCliVersion)
	if !isDevelopment && brand.CompareVersions(c.App.Version, c.Cli.MinimumCliVersion) < 0 {
		c.Incompatible = "cli"
		return c.record("Instance", started, "", &output.Error{
			Code:    "incompatible_cli",
			Message: fmt.Sprintf("the server needs %s %s or newer; this is %s", c.App.Name, c.Cli.MinimumCliVersion, c.App.Version),
			Next:    []output.Next{{Command: c.App.Name + " update", Reason: "install the newest version this server supports"}},
		})
	}
	detail := fmt.Sprintf("Marquekey, API v1, accepts this CLI (%s)", c.App.Version)
	if isDevelopment {
		detail += "; development version, not checked"
	}
	return c.record("Instance", started, detail, nil)
}

func (c *Check) Token(ctx context.Context) (output.CheckStep, error) {
	started := time.Now()
	credential := &CurrentCredential{}
	if err := c.Client.JSON(ctx, http.MethodGet, "/v1/credentials/current", nil, credential); err != nil {
		return c.record("Token", started, "", err)
	}
	c.Credential = credential
	detail := credential.Kind + " of " + credential.User.Email
	if credential.KeyDetail != nil {
		detail = fmt.Sprintf("API key %q (%s) of %s", credential.KeyDetail.Name, credential.KeyDetail.KeyPrefix, credential.User.Email)
	}
	if credential.Kind == KindCLISession {
		detail = "CLI session of " + credential.User.Email
	}
	expires := credential.ExpiresAt()
	days := int(time.Until(expires).Hours() / 24)
	if !expires.IsZero() {
		detail += fmt.Sprintf(", expires %s (%d days)", expires.Format("2006-01-02 15:04"), days)
	}
	detail += "; server " + credential.ServerVersion
	if !brand.IsDevelopment(credential.ServerVersion) && brand.CompareVersions(credential.ServerVersion, brand.MinimumServerVersion) < 0 {
		c.Incompatible = "server"
		return c.record("Token", started, "", &output.Error{
			Code:    "incompatible_server",
			Message: fmt.Sprintf("the server runs %s and this CLI needs %s or newer", credential.ServerVersion, brand.MinimumServerVersion),
			Next:    []output.Next{{Command: c.App.Name + " update", Reason: "install the newest version this server supports"}},
		})
	}
	step, err := c.record("Token", started, detail, nil)
	isShortSession := credential.Kind == KindCLISession && credential.ModeMax != nil && *credential.ModeMax == "live"
	if !expires.IsZero() && days <= 14 && !isShortSession {
		step = c.warnLast("credential_expiring")
	}
	return step, err
}

var roleSummary = map[string]string{
	"owner":     "everything; roots, issuers and Go live stay in the dashboard",
	"admin":     "products, catalog, plans, customers, licenses, webhooks, API keys and users",
	"developer": "everything in test mode, read only in live mode",
	"sales":     "customers and licenses",
	"support":   "key rotation, deactivations and offline activations; reads plans and licenses",
	"viewer":    "read only",
}

func (c *Check) Access(context.Context) (output.CheckStep, error) {
	started := time.Now()
	credential := c.Credential
	if credential == nil {
		return c.record("Access", started, "", output.Fail("credential_missing", "the token could not be checked"))
	}
	if credential.Role == nil {
		_, err := c.record("Access", started, "no role in "+credential.Vendor.Slug, nil)
		return c.warnLast("missing_permission"), err
	}
	role := *credential.Role
	detail := fmt.Sprintf("%s of %s: %s", role, credential.Vendor.Slug, roleSummary[role])
	isTestOnlySession := false
	switch {
	case credential.KeyDetail != nil:
		detail += fmt.Sprintf("; %s mode key with %d scopes", credential.Mode, len(credential.KeyDetail.Scopes))
	case credential.ModeMax != nil && *credential.ModeMax == "live":
		detail += "; test and live mode"
	default:
		isTestOnlySession = credential.Kind == KindCLISession
		detail += "; test mode only"
	}
	step, err := c.record("Access", started, detail, nil)
	if isTestOnlySession {
		c.Steps[len(c.Steps)-1].Next = []output.Next{{Command: c.App.Name + " auth login --browser --live", Reason: "sign in again to work in live mode"}}
		step = c.Steps[len(c.Steps)-1]
	}
	return step, err
}

func PrintStep(a *app.App, step output.CheckStep) {
	mark := a.Out.Paint(output.Green, "✓")
	switch step.Result {
	case StepFailed:
		mark = a.Out.Paint(output.Red, "✗")
	case StepWarning:
		mark = a.Out.Paint(output.Yellow, "!")
	}
	a.Out.Notice("%s %-10s %s", mark, step.Name, step.Detail)
}
