package update

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/brand"
	"github.com/marquekey/marquekey/apps/cli/internal/contexts"
	"github.com/marquekey/marquekey/apps/cli/internal/output"

	"github.com/spf13/cobra"
)

const maxDownload = 512 << 20

var (
	Executable = os.Executable
	Download   = &http.Client{Timeout: 5 * time.Minute}
	Trust      = func() (Checker, error) { return Official() }
)

type Checker interface {
	Check(bundleJSON []byte, body []byte) (string, error)
}

type Latest struct {
	Version              string `json:"version"`
	MinimumServerVersion string `json:"minimumServerVersion"`
	ManifestURL          string `json:"manifestUrl"`
	SignatureURL         string `json:"signatureUrl"`
}

type answer struct {
	ServerVersion string  `json:"serverVersion"`
	Latest        *Latest `json:"latest"`
	Reason        *string `json:"reason"`
}

type Result struct {
	Installed       string `json:"installed"`
	Available       string `json:"available,omitempty"`
	ServerVersion   string `json:"serverVersion,omitempty"`
	UpdateAvailable bool   `json:"updateAvailable"`
	Path            string `json:"path,omitempty"`
	Manager         string `json:"manager,omitempty"`
	Command         string `json:"command,omitempty"`
}

var reasons = map[string]string{
	"updates_disabled":   "the server has no origin of updates",
	"origin_unreachable": "the server has not read its release manifest yet",
	"no_compatible_cli":  "no published CLI supports the version of the server",
}

func Command(a *app.App) *cobra.Command {
	var check bool
	command := &cobra.Command{
		Use:   "update",
		Short: "Install the newest CLI that the server of the profile supports",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			return run(cmd.Context(), a, check)
		},
	}
	command.Flags().BoolVar(&check, "check", false, "only say which version the server supports")
	return command
}

func Manager(executable string) (string, string) {
	normalized := filepath.ToSlash(executable)
	switch {
	case strings.Contains(normalized, "/node_modules/"):
		return "npm", "npm install --global @marquekey/cli@latest"
	case strings.Contains(normalized, "/Cellar/"):
		return "brew", "brew upgrade marquekey/tap/marquekey"
	}
	return "", ""
}

func current() (string, error) {
	executable, err := Executable()
	if err == nil {
		executable, err = filepath.EvalSymlinks(executable)
	}
	if err != nil {
		return "", output.Internal(err)
	}
	return executable, nil
}

func unavailable(message string) *output.Error {
	return &output.Error{Code: "local_error", Message: message}
}

func get(ctx context.Context, address string) ([]byte, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, output.Internal(err)
	}
	response, err := Download.Do(request)
	if err != nil {
		return nil, &output.Error{Code: "unreachable_connect", Message: "could not download " + address + ": " + err.Error()}
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, unavailable(address + " answered " + response.Status)
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, maxDownload))
	if err != nil {
		return nil, &output.Error{Code: "unreachable_connect", Message: "could not download " + address + ": " + err.Error()}
	}
	return data, nil
}

func run(ctx context.Context, a *app.App, check bool) error {
	executable, err := current()
	if err != nil {
		return err
	}
	if manager, command := Manager(executable); manager != "" {
		a.Out.Human("This CLI was installed by %s; update it with: %s", manager, command)
		a.Out.Result(Result{Installed: a.Version, Manager: manager, Command: command})
		return nil
	}
	conn, _, err := contexts.Connect(ctx, a)
	if err != nil {
		return err
	}
	var found answer
	if err := conn.Client.JSON(ctx, http.MethodGet, "/v1/cli/update", nil, &found); err != nil {
		return err
	}
	host := strings.TrimPrefix(strings.TrimPrefix(conn.Target.Origin, "https://"), "http://")
	if found.Latest == nil {
		reason := "the server has no CLI to offer"
		if found.Reason != nil && reasons[*found.Reason] != "" {
			reason = reasons[*found.Reason]
		}
		return unavailable(host + ": " + reason)
	}
	latest := found.Latest
	a.Out.Human("Installed   %s %s", a.Name, a.Version)
	a.Out.Human("Available   %s %s, the newest this server supports (%s runs %s)", a.Name, latest.Version, host, found.ServerVersion)
	result := Result{Installed: a.Version, Available: latest.Version, ServerVersion: found.ServerVersion, UpdateAvailable: latest.Version != a.Version}
	if !result.UpdateAvailable {
		a.Out.Human("%s %s is up to date", a.Name, a.Version)
		a.Out.Result(result)
		return nil
	}
	if brand.CompareVersions(latest.Version, a.Version) < 0 && !brand.IsDevelopment(a.Version) {
		a.Out.Human("  installs an older version because %s runs %s", host, found.ServerVersion)
	}
	if check {
		a.Out.Result(result)
		return nil
	}
	trust, err := Trust()
	if err != nil {
		return output.Internal(err)
	}
	result.Path, err = install(ctx, a, trust, latest, executable)
	if err != nil {
		return err
	}
	a.Out.Result(result)
	return nil
}

func install(ctx context.Context, a *app.App, trust Checker, latest *Latest, executable string) (string, error) {
	body, err := get(ctx, latest.ManifestURL)
	if err != nil {
		return "", err
	}
	signature, err := get(ctx, latest.SignatureURL)
	if err != nil {
		return "", err
	}
	tag, err := trust.Check(signature, body)
	if err != nil {
		return "", err
	}
	file, err := PickFile(body, tag, latest.Version, runtime.GOOS+"/"+runtime.GOARCH)
	if err != nil {
		return "", err
	}
	base, err := url.Parse(latest.ManifestURL)
	if err != nil {
		return "", output.Internal(err)
	}
	binary, err := get(ctx, base.ResolveReference(&url.URL{Path: file.Path}).String())
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(binary)
	if hex.EncodeToString(sum[:]) != file.SHA256 {
		return "", signatureInvalid("the downloaded CLI does not match the SHA-256 of the signed manifest")
	}
	a.Out.Notice("Downloaded, signature and SHA-256 verified")
	if err := replace(executable, binary); err != nil {
		return "", &output.Error{Code: "local_error", Message: "cannot write " + filepath.Dir(executable) + ": " + err.Error()}
	}
	confirmed, _ := exec.Command(executable, "--version").Output()
	a.Out.Notice("%s installed at %s", strings.TrimSpace(string(confirmed)), executable)
	return executable, nil
}

func replace(executable string, binary []byte) error {
	temporary, err := os.CreateTemp(filepath.Dir(executable), "."+filepath.Base(executable)+"-update-*")
	if err != nil {
		return err
	}
	defer os.Remove(temporary.Name())
	if _, err := io.Copy(temporary, bytes.NewReader(binary)); err != nil {
		temporary.Close()
		return err
	}
	if err := temporary.Close(); err != nil {
		return err
	}
	if err := os.Chmod(temporary.Name(), 0o755); err != nil {
		return err
	}
	if runtime.GOOS == "windows" {
		old := strings.TrimSuffix(executable, ".exe") + ".old.exe"
		_ = os.Remove(old)
		if err := os.Rename(executable, old); err != nil {
			return err
		}
	}
	return os.Rename(temporary.Name(), executable)
}

func CleanOld() {
	if runtime.GOOS != "windows" {
		return
	}
	executable, err := Executable()
	if err != nil {
		return
	}
	_ = os.Remove(strings.TrimSuffix(executable, ".exe") + ".old.exe")
}
