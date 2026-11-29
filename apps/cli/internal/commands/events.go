package commands

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/output"

	"github.com/spf13/cobra"
)

const (
	tailPageSize     = "100"
	maxTailPages     = 10
	defaultTailEvery = 2 * time.Second
	millisecondsUTC  = "2006-01-02T15:04:05.000Z07:00"
)

type feed struct {
	path    string
	label   string
	columns []string
	filters [][2]string
}

var eventFeed = feed{
	path: "/v1/events", label: "action", columns: []string{"id", "at", "action", "licenseId", "customerId"},
	filters: [][2]string{
		{"productId", "only this product id"}, {"licenseId", "only this license id"}, {"customerId", "only this customer id"},
		{"action", "only this action, such as license.suspended or activation.*"}, {"actorId", "only this actor id"},
	},
}

var logFeed = feed{
	path: "/v1/dev/request-logs", label: "route", columns: []string{"at", "method", "route", "status", "code", "durationMs", "credentialKind"},
	filters: [][2]string{
		{"status", "only this HTTP status"}, {"statusClass", "2xx, 3xx, 4xx or 5xx"}, {"route", "only this route template"},
		{"credentialKind", "cookie, cli, api_key or instance"}, {"licenseId", "only this license id"},
		{"instanceJkt", "only this instance id"}, {"requestId", "only this request id"},
	},
}

type filterSet struct {
	values   map[string]*string
	from, to string
}

func kebab(name string) string {
	out := []rune{}
	for _, r := range name {
		if r >= 'A' && r <= 'Z' {
			out = append(out, '-', r+('a'-'A'))
			continue
		}
		out = append(out, r)
	}
	return string(out)
}

func (f *filterSet) bind(cmd *cobra.Command, spec feed) {
	f.values = map[string]*string{}
	for _, filter := range spec.filters {
		value := new(string)
		cmd.Flags().StringVar(value, kebab(filter[0]), "", filter[1])
		f.values[filter[0]] = value
	}
	cmd.Flags().StringVar(&f.from, "from", "", "only after this time, RFC 3339")
	cmd.Flags().StringVar(&f.to, "to", "", "only before this time, RFC 3339")
}

func (f *filterSet) query() url.Values {
	query := url.Values{}
	for param, value := range f.values {
		if *value != "" {
			query.Set(param, *value)
		}
	}
	if f.from != "" {
		query.Set("from", f.from)
	}
	if f.to != "" {
		query.Set("to", f.to)
	}
	return query
}

func eventsCommand(a *app.App) *cobra.Command {
	root := &cobra.Command{Use: "events", Short: "Read the events of the mode"}
	list := &cobra.Command{Use: "list", Short: "List events, newest first"}
	tail := &cobra.Command{Use: "tail", Short: "Follow new events as they happen", Annotations: map[string]string{"output": output.KindNDJSON}}
	configureList(a, list, eventFeed, nil)
	configureTail(a, tail, eventFeed)
	root.AddCommand(list, tail)
	return root
}

type followOptions struct {
	follow   bool
	interval time.Duration
}

func logsCommand(a *app.App) *cobra.Command {
	cmd := &cobra.Command{Use: "logs", Short: "List the request logs of test mode, newest first; --tail follows them"}
	follow := &followOptions{}
	cmd.Flags().BoolVar(&follow.follow, "tail", false, "keep running and print new requests as they arrive")
	cmd.Flags().DurationVar(&follow.interval, "interval", defaultTailEvery, "time between checks with --tail")
	configureList(a, cmd, logFeed, follow)
	return cmd
}

func configureList(a *app.App, cmd *cobra.Command, spec feed, follow *followOptions) {
	var f filterSet
	var p paging
	cmd.Args = cobra.NoArgs
	cmd.RunE = func(cmd *cobra.Command, _ []string) error {
		if follow != nil && follow.follow {
			return runTail(cmd, a, spec, &f, follow.interval)
		}
		s, err := open(cmd.Context(), a)
		if err != nil {
			return err
		}
		result, err := s.page(cmd.Context(), spec.path, f.query(), &p)
		if err != nil {
			return err
		}
		s.table(result, spec.columns...)
		a.Out.Result(result)
		return nil
	}
	f.bind(cmd, spec)
	p.bind(cmd)
}

func configureTail(a *app.App, cmd *cobra.Command, spec feed) {
	var f filterSet
	var interval time.Duration
	cmd.Args = cobra.NoArgs
	cmd.RunE = func(cmd *cobra.Command, _ []string) error {
		return runTail(cmd, a, spec, &f, interval)
	}
	f.bind(cmd, spec)
	cmd.Flags().DurationVar(&interval, "interval", defaultTailEvery, "time between checks")
}

func runTail(cmd *cobra.Command, a *app.App, spec feed, f *filterSet, interval time.Duration) error {
	ctx := cmd.Context()
	if interval <= 0 {
		return &output.Error{Code: "invalid_flag", Message: "--interval must be more than 0", Path: "--interval"}
	}
	s, err := open(ctx, a)
	if err != nil {
		return err
	}
	since := a.Now().UTC().Format(millisecondsUTC)
	if f.from != "" {
		since = f.from
	}
	seen := map[string]string{}
	for {
		fresh, err := s.fresh(ctx, spec, f, &since, seen)
		if err != nil {
			if ctx.Err() != nil {
				a.Out.Result(nil)
				return nil
			}
			return err
		}
		for _, entry := range fresh {
			emit(a, spec, entry)
		}
		select {
		case <-ctx.Done():
			a.Out.Result(nil)
			return nil
		case <-time.After(interval):
		}
	}
}

func emit(a *app.App, spec feed, entry map[string]any) {
	name, _ := entry[spec.label].(string)
	if a.Out.JSON {
		a.Out.Event(map[string]any{"type": "event", "event": name, "id": entry["id"], "data": entry})
		return
	}
	fmt.Fprintf(a.Stdout, "%s  %s  %s\n", cell(entry["at"]), a.Out.Paint(output.Dim, name), cell(entry["id"]))
}

func (s *session) fresh(ctx context.Context, spec feed, f *filterSet, since *string, seen map[string]string) ([]map[string]any, error) {
	query := f.query()
	query.Set("from", *since)
	query.Set("limit", tailPageSize)
	found := []map[string]any{}
	for count := 0; count < maxTailPages; count++ {
		page, err := s.object(ctx, http.MethodGet, spec.path, query, nil)
		if err != nil {
			return nil, err
		}
		items, _ := page["data"].([]any)
		for _, item := range items {
			entry, _ := item.(map[string]any)
			if id, _ := entry["id"].(string); id != "" && seen[id] == "" {
				found = append(found, entry)
			}
		}
		next, _ := page["nextCursor"].(string)
		if next == "" {
			break
		}
		query.Set("cursor", next)
	}
	sort.SliceStable(found, func(i, j int) bool { return cell(found[i]["at"]) < cell(found[j]["at"]) })
	for _, entry := range found {
		id, _ := entry["id"].(string)
		at, _ := entry["at"].(string)
		seen[id] = at
		if at > *since {
			*since = at
		}
	}
	for id, at := range seen {
		if at < *since {
			delete(seen, id)
		}
	}
	return found, nil
}
