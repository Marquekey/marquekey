package commands

import (
	"encoding/json"
	"net/http"
	"net/url"

	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/output"

	"github.com/spf13/cobra"
)

func productsCommand(a *app.App) *cobra.Command {
	root := &cobra.Command{Use: "products", Short: "List, create and archive products, and move their catalog as a file"}
	root.AddCommand(productsList(a), productsGet(a), productsCreate(a), productsArchive(a), catalogCommand(a))
	return root
}

func productsList(a *app.App) *cobra.Command {
	var archived bool
	var p paging
	cmd := &cobra.Command{
		Use:   "list",
		Short: "List the products",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			s, err := open(cmd.Context(), a)
			if err != nil {
				return err
			}
			query := url.Values{}
			if archived {
				query.Set("archived", "true")
			}
			result, err := s.page(cmd.Context(), "/v1/products", query, &p)
			if err != nil {
				return err
			}
			s.table(result, "id", "slug", "name", "saleMode")
			a.Out.Result(result)
			return nil
		},
	}
	cmd.Flags().BoolVar(&archived, "archived", false, "list archived products")
	p.bind(cmd)
	return cmd
}

func productsGet(a *app.App) *cobra.Command {
	return &cobra.Command{
		Use:   "get <product>",
		Short: "Show a product by slug or id",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			s, err := open(cmd.Context(), a)
			if err != nil {
				return err
			}
			product, err := s.productByRef(cmd.Context(), args[0])
			if err != nil {
				return err
			}
			s.fields(product, "id", "slug", "name", "saleMode", "srcUrl", "defaultLocale", "archivedAt")
			a.Out.Result(product)
			return nil
		},
	}
}

func productsCreate(a *app.App) *cobra.Command {
	var slug, name, saleMode, locale string
	cmd := &cobra.Command{
		Use:   "create",
		Short: "Create a product",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			s, err := open(cmd.Context(), a)
			if err != nil {
				return err
			}
			yes, _ := cmd.Flags().GetBool("yes")
			if err := s.guard(cmd.Context(), yes, "products.create", "create product "+slug); err != nil {
				return err
			}
			body := map[string]any{"slug": slug, "name": name}
			if saleMode != "" {
				body["saleMode"] = saleMode
			}
			if locale != "" {
				body["defaultLocale"] = locale
			}
			product, err := s.object(cmd.Context(), http.MethodPost, "/v1/products", nil, body)
			if err != nil {
				return err
			}
			s.fields(product, "id", "slug", "name", "saleMode")
			a.Out.Result(product)
			return nil
		},
	}
	yesFlag(cmd)
	cmd.Flags().StringVar(&slug, "slug", "", "slug: lowercase letters, digits and dashes")
	cmd.Flags().StringVar(&name, "name", "", "display name")
	cmd.Flags().StringVar(&saleMode, "sale-mode", "", "sales_led, self_service or hybrid")
	cmd.Flags().StringVar(&locale, "locale", "", "default locale, such as en")
	_ = cmd.MarkFlagRequired("slug")
	_ = cmd.MarkFlagRequired("name")
	return cmd
}

func productsArchive(a *app.App) *cobra.Command {
	cmd := &cobra.Command{
		Use:   "archive <product>",
		Short: "Archive a product",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			s, err := open(cmd.Context(), a)
			if err != nil {
				return err
			}
			id, err := s.productID(cmd.Context(), args[0])
			if err != nil {
				return err
			}
			yes, _ := cmd.Flags().GetBool("yes")
			if err := s.guard(cmd.Context(), yes, "products.archive", "archive product "+args[0]); err != nil {
				return err
			}
			product, err := s.object(cmd.Context(), http.MethodPost, "/v1/products/"+url.PathEscape(id)+"/archive", nil, nil)
			if err != nil {
				return err
			}
			s.fields(product, "id", "slug", "archivedAt")
			a.Out.Result(product)
			return nil
		},
	}
	yesFlag(cmd)
	return cmd
}

func catalogCommand(a *app.App) *cobra.Command {
	root := &cobra.Command{Use: "catalog", Short: "Export and import the catalog of the product of the context (--product)"}
	var out string
	export := &cobra.Command{
		Use:   "export",
		Short: "Write the catalog (features, limits and metadata schema) as a JSON file",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			s, err := open(cmd.Context(), a)
			if err != nil {
				return err
			}
			id, err := s.productID(cmd.Context(), s.productContext())
			if err != nil {
				return err
			}
			catalog, err := s.call(cmd.Context(), http.MethodGet, "/v1/products/"+url.PathEscape(id)+"/catalog", nil, nil)
			if err != nil {
				return err
			}
			if out == "" {
				a.Out.Human("%s", mustIndent(catalog))
				a.Out.Result(catalog)
				return nil
			}
			if err := writeFile(out, append(mustIndent(catalog), '\n'), 0o644); err != nil {
				return err
			}
			a.Out.Notice("catalog written to %s", out)
			a.Out.Result(map[string]any{"out": out})
			return nil
		},
	}
	export.Flags().StringVar(&out, "out", "", "file to write (default: print it)")
	var prune bool
	importCommand := &cobra.Command{
		Use:   "import <file>",
		Short: "Apply a catalog file to the product",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			data, err := readFile("<file>", args[0])
			if err != nil {
				return err
			}
			var catalog any
			if json.Unmarshal(data, &catalog) != nil {
				return output.Fail("invalid_flag", "%s is not valid JSON", args[0])
			}
			s, err := open(cmd.Context(), a)
			if err != nil {
				return err
			}
			id, err := s.productID(cmd.Context(), s.productContext())
			if err != nil {
				return err
			}
			yes, _ := cmd.Flags().GetBool("yes")
			if err := s.guard(cmd.Context(), yes, "catalog.import", "import the catalog of "+s.productContext()); err != nil {
				return err
			}
			query := url.Values{}
			if prune {
				query.Set("prune", "true")
			}
			result, err := s.object(cmd.Context(), http.MethodPut, "/v1/products/"+url.PathEscape(id)+"/catalog", query, catalog)
			if err != nil {
				return err
			}
			a.Out.Notice("catalog imported")
			a.Out.Result(result)
			return nil
		},
	}
	yesFlag(importCommand)
	importCommand.Flags().BoolVar(&prune, "prune", false, "archive the features and limits that are not in the file")
	root.AddCommand(export, importCommand)
	return root
}

func mustIndent(value any) []byte {
	data, _ := json.MarshalIndent(value, "", "  ")
	return data
}
