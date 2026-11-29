package commands

import (
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/output"

	"github.com/spf13/cobra"
)

func plansCommand(a *app.App) *cobra.Command {
	root := &cobra.Command{Use: "plans", Short: "List, create, change and archive plans"}
	root.AddCommand(plansList(a), plansGet(a), planWrite(a, true), planWrite(a, false), planAction(a, "archive", "Archive a plan"), planAction(a, "copy-to-live", "Copy a test plan to live mode"))
	return root
}

func plansList(a *app.App) *cobra.Command {
	var archived bool
	var p paging
	cmd := &cobra.Command{
		Use:   "list",
		Short: "List the plans of the product (--product) or of every product",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			s, err := open(cmd.Context(), a)
			if err != nil {
				return err
			}
			query := url.Values{}
			if ref := s.productContext(); ref != "" {
				id, err := s.productID(cmd.Context(), ref)
				if err != nil {
					return err
				}
				query.Set("productId", id)
			}
			if archived {
				query.Set("archived", "true")
			}
			result, err := s.page(cmd.Context(), "/v1/plans", query, &p)
			if err != nil {
				return err
			}
			s.table(result, "id", "slug", "name", "maxActivations", "features", "sellable")
			a.Out.Result(result)
			return nil
		},
	}
	cmd.Flags().BoolVar(&archived, "archived", false, "list archived plans")
	p.bind(cmd)
	return cmd
}

func plansGet(a *app.App) *cobra.Command {
	return &cobra.Command{
		Use:   "get <plan>",
		Short: "Show a plan by id",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			s, err := open(cmd.Context(), a)
			if err != nil {
				return err
			}
			plan, err := s.object(cmd.Context(), http.MethodGet, "/v1/plans/"+url.PathEscape(args[0]), nil, nil)
			if err != nil {
				return err
			}
			s.fields(plan, "id", "slug", "name", "productId", "maxActivations", "documentSeconds", "graceSeconds", "features", "limits", "sellable", "archivedAt")
			a.Out.Result(plan)
			return nil
		},
	}
}

func parseLimitFlags(entries []string) (map[string]any, error) {
	limits := map[string]any{}
	for _, entry := range entries {
		key, text, found := strings.Cut(entry, "=")
		value, err := strconv.ParseInt(text, 10, 64)
		if !found || key == "" || err != nil || value < 0 {
			return nil, &output.Error{Code: "invalid_flag", Message: "--limit must be key=value with a whole number, got " + strconv.Quote(entry), Path: "--limit"}
		}
		limits[key] = value
	}
	return limits, nil
}

func planWrite(a *app.App, create bool) *cobra.Command {
	var slug, name, term string
	var maxActivations, documentSeconds, graceSeconds int
	var features, limits []string
	var sellable, wildcard bool
	use, short := "update <plan>", "Change a plan"
	args := cobra.ExactArgs(1)
	if create {
		use, short, args = "create", "Create a plan in the product (--product)", cobra.NoArgs
	}
	cmd := &cobra.Command{
		Use:   use,
		Short: short,
		Args:  args,
		RunE: func(cmd *cobra.Command, args []string) error {
			flags := cmd.Flags()
			body := map[string]any{}
			if flags.Changed("name") {
				body["name"] = name
			}
			if flags.Changed("max-activations") {
				body["maxActivations"] = maxActivations
			}
			if flags.Changed("document-seconds") {
				body["documentSeconds"] = documentSeconds
			}
			if flags.Changed("grace-seconds") {
				body["graceSeconds"] = graceSeconds
			}
			if flags.Changed("term") {
				body["termDefault"] = term
			}
			if flags.Changed("features") {
				body["features"] = append([]string{}, features...)
			}
			if flags.Changed("sellable") {
				body["sellable"] = sellable
			}
			if flags.Changed("wildcard") {
				body["wildcard"] = wildcard
			}
			if flags.Changed("limit") {
				parsed, err := parseLimitFlags(limits)
				if err != nil {
					return err
				}
				body["limits"] = parsed
			}
			s, err := open(cmd.Context(), a)
			if err != nil {
				return err
			}
			method, path := http.MethodPatch, ""
			if create {
				id, err := s.productID(cmd.Context(), s.productContext())
				if err != nil {
					return err
				}
				body["productId"], body["slug"] = id, slug
				method, path = http.MethodPost, "/v1/plans"
			} else {
				if len(body) == 0 {
					return output.Fail("invalid_flag", "nothing to change: pass at least one flag")
				}
				path = "/v1/plans/" + url.PathEscape(args[0])
			}
			yes, _ := flags.GetBool("yes")
			if err := s.guard(cmd.Context(), yes, operationName("plans", cmd.Name()), cmd.Name()+" plan"); err != nil {
				return err
			}
			plan, err := s.object(cmd.Context(), method, path, nil, body)
			if err != nil {
				return err
			}
			s.fields(plan, "id", "slug", "name", "maxActivations", "features", "limits")
			a.Out.Result(plan)
			return nil
		},
	}
	yesFlag(cmd)
	flags := cmd.Flags()
	if create {
		flags.StringVar(&slug, "slug", "", "slug: lowercase letters, digits and dashes")
		_ = cmd.MarkFlagRequired("slug")
		flags.StringVar(&name, "name", "", "display name")
		_ = cmd.MarkFlagRequired("name")
	} else {
		flags.StringVar(&name, "name", "", "display name")
	}
	flags.IntVar(&maxActivations, "max-activations", 0, "instances that can be active at once")
	flags.IntVar(&documentSeconds, "document-seconds", 0, "life of a signed document")
	flags.IntVar(&graceSeconds, "grace-seconds", 0, "grace after the document expires")
	flags.StringVar(&term, "term", "", "default term: fixed, perpetual or trial")
	flags.StringSliceVar(&features, "features", nil, "features, comma separated")
	flags.StringArrayVar(&limits, "limit", nil, "limit as key=value (repeatable)")
	flags.BoolVar(&sellable, "sellable", false, "show the plan in the store")
	flags.BoolVar(&wildcard, "wildcard", false, "include every feature of the catalog")
	return cmd
}

func planAction(a *app.App, name string, short string) *cobra.Command {
	cmd := &cobra.Command{
		Use:   name + " <plan>",
		Short: short,
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			s, err := open(cmd.Context(), a)
			if err != nil {
				return err
			}
			yes, _ := cmd.Flags().GetBool("yes")
			if err := s.guard(cmd.Context(), yes, operationName("plans", name), name+" plan "+args[0]); err != nil {
				return err
			}
			plan, err := s.object(cmd.Context(), http.MethodPost, "/v1/plans/"+url.PathEscape(args[0])+"/"+name, nil, nil)
			if err != nil {
				return err
			}
			s.fields(plan, "id", "slug", "name", "archivedAt")
			a.Out.Result(plan)
			return nil
		},
	}
	yesFlag(cmd)
	return cmd
}
