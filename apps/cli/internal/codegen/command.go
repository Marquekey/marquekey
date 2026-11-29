package codegen

import (
	"context"
	"net/url"
	"os"
	"path/filepath"

	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/contexts"
	"github.com/marquekey/marquekey/apps/cli/internal/output"

	"github.com/spf13/cobra"
)

type Result struct {
	Lang    string `json:"lang"`
	Out     string `json:"out"`
	Written bool   `json:"written"`
	Checked bool   `json:"checked"`
}

func defaultOut(lang string) string {
	if lang == LangGo {
		return "marquekey_gen.go"
	}
	return filepath.Join("src", "marquekey.gen.ts")
}

func fetch(ctx context.Context, a *app.App) (*Catalog, error) {
	conn, _, err := contexts.Connect(ctx, a)
	if err != nil {
		return nil, err
	}
	product := ""
	if a.Out.Context != nil {
		product = a.Out.Context.Product
	}
	if product == "" {
		return nil, (&output.Error{Code: "invalid_flag", Message: "there is no product: pass --product or read the catalog from a file with --from"}).
			WithNext(output.Next{Command: a.Name + " codegen --product <id>", Reason: "choose the product"})
	}
	catalog := &Catalog{}
	if err := conn.Client.JSON(ctx, "GET", "/v1/products/"+url.PathEscape(product)+"/catalog", nil, catalog); err != nil {
		return nil, err
	}
	if catalog.V != 1 {
		return nil, output.Fail("incompatible_server", "the server answered a catalog version %d that this CLI does not know; update the CLI", catalog.V)
	}
	return catalog, nil
}

func load(ctx context.Context, a *app.App, from string) (*Catalog, error) {
	if from == "" {
		return fetch(ctx, a)
	}
	data, err := os.ReadFile(from)
	if err != nil {
		return nil, output.Fail("local_error", "cannot read --from %s: %v", from, err)
	}
	return Parse(data)
}

func Command(a *app.App) *cobra.Command {
	var from, out, lang, pkg string
	var check bool
	cmd := &cobra.Command{
		Use:   "codegen",
		Short: "Generate typed features, limits and metadata from the product catalog",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			if lang != LangTS && lang != LangGo {
				return output.Fail("invalid_flag", "--lang must be %s or %s", LangTS, LangGo)
			}
			if out == "" {
				out = defaultOut(lang)
			}
			catalog, err := load(cmd.Context(), a, from)
			if err != nil {
				return err
			}
			generated, err := Generate(catalog, lang, pkg)
			if err != nil {
				return err
			}
			if check {
				return verify(a, out, lang, from, string(generated))
			}
			if err := os.MkdirAll(filepath.Dir(out), 0o755); err != nil {
				return output.Internal(err)
			}
			if err := os.WriteFile(out, generated, 0o644); err != nil {
				return output.Internal(err)
			}
			a.Out.Result(Result{Lang: lang, Out: out, Written: true})
			return nil
		},
	}
	flags := cmd.Flags()
	flags.StringVar(&from, "from", "", "read the catalog from an exported file instead of the API")
	flags.StringVar(&out, "out", "", "output file (default src/marquekey.gen.ts, or marquekey_gen.go with --lang go)")
	flags.StringVar(&lang, "lang", LangTS, "language: ts or go")
	flags.StringVar(&pkg, "package", "main", "Go package name (with --lang go)")
	flags.BoolVar(&check, "check", false, "fail with exit 12 when the output file differs from the catalog")
	return cmd
}

func verify(a *app.App, out string, lang string, from string, generated string) error {
	current, err := os.ReadFile(out)
	if err == nil && string(current) == generated {
		a.Out.Result(Result{Lang: lang, Out: out, Checked: true})
		return nil
	}
	message := out + " does not exist"
	if err == nil {
		message = out + " is out of date with the catalog:\n" + Diff(string(current), generated)
	}
	command := []string{"codegen", "--lang", lang, "--out", out}
	if from != "" {
		command = append(command, "--from", from)
	}
	return (&output.Error{Code: "catalog_drift", Message: message}).WithNext(output.Next{
		Command: a.NextContext().Retry(command...),
		Reason:  "regenerate the file",
	})
}
