package completion

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/auth"
	"github.com/marquekey/marquekey/apps/cli/internal/contexts"
	"github.com/marquekey/marquekey/apps/cli/internal/output"
	"github.com/marquekey/marquekey/apps/cli/internal/profiles"

	"github.com/spf13/cobra"
)

var (
	Timeout  = time.Second
	CacheAge = 30 * time.Second
)

type Completer struct {
	a *app.App
}

func New(a *app.App) *Completer {
	return &Completer{a: a}
}

type session struct {
	conn     *auth.Connection
	folder   *contexts.Folder
	resolved *contexts.Resolved
}

func (s *session) context(a *app.App) *contexts.Resolved {
	if s.resolved == nil {
		s.resolved, _ = s.folder.Resolve(a, "", "")
	}
	if s.resolved == nil {
		s.resolved = &contexts.Resolved{}
	}
	return s.resolved
}

type request struct {
	args       []string
	toComplete string
}

type compute func(ctx context.Context, s *session, r request) ([]cobra.Completion, cobra.ShellCompDirective, error)

type keyOf func(cmd *cobra.Command, r request) (string, bool)

type cached struct {
	Items     []cobra.Completion       `json:"items"`
	Directive cobra.ShellCompDirective `json:"directive"`
}

func (c *Completer) hint(err error, target *auth.Target) string {
	typed, _ := output.As[*output.Error](err)
	host := strings.TrimPrefix(strings.TrimPrefix(target.Origin, "https://"), "http://")
	switch {
	case typed == nil:
		return host + " did not answer"
	case strings.Contains(typed.Message, "keychain"):
		return "keychain locked"
	case typed.ExitCode() == 3:
		return "signed out: run " + c.a.Name + " auth login --profile " + target.Profile
	case typed.ExitCode() == 8:
		return host + " did not answer"
	}
	return ""
}

func (c *Completer) completion(name string, key keyOf, work compute) cobra.CompletionFunc {
	return func(cmd *cobra.Command, args []string, toComplete string) ([]cobra.Completion, cobra.ShellCompDirective) {
		r := request{args: args, toComplete: toComplete}
		extra, ok := key(cmd, r)
		if !ok {
			return nil, cobra.ShellCompDirectiveNoFileComp
		}
		a := c.a
		a.Out = &output.Printer{Stdout: io.Discard, Stderr: io.Discard, JSON: true}
		folder, err := contexts.Open(a)
		if err != nil {
			return nil, cobra.ShellCompDirectiveNoFileComp
		}
		local, err := auth.Open(a)
		if err != nil {
			return nil, cobra.ShellCompDirectiveNoFileComp
		}
		located := folder.Auth()
		target, err := local.Resolve(a, located.Profile)
		if err != nil {
			return cobra.AppendActiveHelp(nil, c.hint(err, &auth.Target{Profile: a.Flags.Profile})), cobra.ShellCompDirectiveNoFileComp
		}
		var settings profiles.Profile
		if target.Settings != nil {
			settings = *target.Settings
		}
		resolved, err := folder.Resolve(a, settings.Mode, settings.Product)
		if err != nil {
			return nil, cobra.ShellCompDirectiveNoFileComp
		}
		cacheKey := profiles.CacheKey("complete", target.Profile, target.Origin, credentialOf(target), folder.Root, resolved.Product, resolved.Mode, name, extra)
		var hit cached
		if local.Store.CacheGet(cacheKey, CacheAge, a.Now(), &hit) {
			return hit.Items, hit.Directive
		}
		ctx, cancel := context.WithTimeout(context.Background(), Timeout)
		defer cancel()
		done := make(chan cached, 1)
		failed := make(chan error, 1)
		go func() {
			conn, err := auth.Connect(ctx, a, folder.Auth())
			if err != nil {
				failed <- err
				return
			}
			conn.Client.Mode = resolved.Mode
			items, directive, err := work(ctx, &session{conn: conn, folder: folder, resolved: resolved}, r)
			if err != nil {
				failed <- err
				return
			}
			done <- cached{Items: items, Directive: directive}
		}()
		select {
		case <-ctx.Done():
			return cobra.AppendActiveHelp(nil, c.hint(nil, target)), cobra.ShellCompDirectiveNoFileComp
		case err := <-failed:
			help := c.hint(err, target)
			if help == "" || ctx.Err() != nil {
				return nil, cobra.ShellCompDirectiveNoFileComp
			}
			return cobra.AppendActiveHelp(nil, help), cobra.ShellCompDirectiveNoFileComp
		case result := <-done:
			local.Store.CachePut(cacheKey, a.Now(), result)
			return result.Items, result.Directive
		}
	}
}

type Source struct {
	Path        string
	Value       string
	Label       string
	Description string
	Params      map[string]any
}

func (c *Completer) Resource(name string, source Source) cobra.CompletionFunc {
	key := func(*cobra.Command, request) (string, bool) {
		return name, true
	}
	return c.completion("api", key, func(ctx context.Context, s *session, _ request) ([]cobra.Completion, cobra.ShellCompDirective, error) {
		path := source.Path
		for parameter, resource := range source.Params {
			value := map[any]string{"products": s.context(c.a).Product}[resource]
			if value == "" {
				return nil, cobra.ShellCompDirectiveNoFileComp, nil
			}
			path = strings.ReplaceAll(path, "{"+parameter+"}", url.PathEscape(value))
		}
		var page struct {
			Data []map[string]any `json:"data"`
		}
		if err := s.conn.JSON(ctx, http.MethodGet, path, nil, &page); err != nil {
			return nil, 0, err
		}
		completions := []cobra.Completion{}
		for _, item := range page.Data {
			value := fmt.Sprint(item[source.Value])
			description := fmt.Sprint(item[source.Label])
			if source.Description != "" && item[source.Description] != nil {
				description += " · " + fmt.Sprint(item[source.Description])
			}
			completions = append(completions, cobra.CompletionWithDesc(value, description))
		}
		return completions, cobra.ShellCompDirectiveNoFileComp, nil
	})
}

func (c *Completer) Profiles() []cobra.Completion {
	local, err := auth.Open(c.a)
	if err != nil {
		return nil
	}
	return local.Config.Names()
}

func credentialOf(target *auth.Target) string {
	sum := sha256.Sum256([]byte(target.Token))
	return hex.EncodeToString(sum[:])
}
