package commands

import (
	"net/http"
	"net/url"

	"github.com/marquekey/marquekey/apps/cli/internal/app"

	"github.com/spf13/cobra"
)

func customersCommand(a *app.App) *cobra.Command {
	root := &cobra.Command{Use: "customers", Short: "List, show and create customers and their contacts"}
	root.AddCommand(customersList(a), customersGet(a), customersCreate(a))
	return root
}

func customersList(a *app.App) *cobra.Command {
	var query string
	var archived bool
	var p paging
	cmd := &cobra.Command{
		Use:   "list",
		Short: "List the customers",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			s, err := open(cmd.Context(), a)
			if err != nil {
				return err
			}
			values := url.Values{}
			if query != "" {
				values.Set("q", query)
			}
			if archived {
				values.Set("archived", "true")
			}
			result, err := s.page(cmd.Context(), "/v1/customers", values, &p)
			if err != nil {
				return err
			}
			s.table(result, "id", "name", "externalRef", "archivedAt")
			a.Out.Result(result)
			return nil
		},
	}
	cmd.Flags().StringVar(&query, "q", "", "search by name or contact email")
	cmd.Flags().BoolVar(&archived, "archived", false, "list archived customers")
	p.bind(cmd)
	return cmd
}

func customersGet(a *app.App) *cobra.Command {
	return &cobra.Command{
		Use:   "get <customer>",
		Short: "Show a customer",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			s, err := open(cmd.Context(), a)
			if err != nil {
				return err
			}
			customer, err := s.object(cmd.Context(), http.MethodGet, "/v1/customers/"+url.PathEscape(args[0]), nil, nil)
			if err != nil {
				return err
			}
			s.fields(customer, "id", "name", "externalRef", "notes", "archivedAt")
			a.Out.Result(customer)
			return nil
		},
	}
}

func customersCreate(a *app.App) *cobra.Command {
	var name, externalRef, notes string
	var emails []string
	cmd := &cobra.Command{
		Use:   "create",
		Short: "Create a customer, with the contacts that receive its license key",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			s, err := open(cmd.Context(), a)
			if err != nil {
				return err
			}
			yes, _ := cmd.Flags().GetBool("yes")
			if err := s.guard(cmd.Context(), yes, "customers.create", "create customer "+name); err != nil {
				return err
			}
			contacts := []any{}
			for _, email := range emails {
				contacts = append(contacts, map[string]any{"email": email})
			}
			body := map[string]any{"name": name, "contacts": contacts}
			if externalRef != "" {
				body["externalRef"] = externalRef
			}
			if notes != "" {
				body["notes"] = notes
			}
			customer, err := s.object(cmd.Context(), http.MethodPost, "/v1/customers", nil, body)
			if err != nil {
				return err
			}
			s.fields(customer, "id", "name", "externalRef")
			a.Out.Result(customer)
			return nil
		},
	}
	yesFlag(cmd)
	cmd.Flags().StringVar(&name, "name", "", "customer name")
	_ = cmd.MarkFlagRequired("name")
	cmd.Flags().StringArrayVar(&emails, "email", nil, "contact email (repeatable)")
	cmd.Flags().StringVar(&externalRef, "external-ref", "", "your own id for the customer")
	cmd.Flags().StringVar(&notes, "notes", "", "private notes")
	return cmd
}
