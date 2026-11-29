package commands

import (
	"net/http"
	"net/url"
	"strings"

	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/output"

	"github.com/spf13/cobra"
)

func activationsCommand(a *app.App) *cobra.Command {
	root := &cobra.Command{Use: "activations", Short: "List and deactivate instances and handle requests from instances without a network"}
	deactivate := &cobra.Command{
		Use:   "deactivate <activation>",
		Short: "Deactivate a lost instance from here, without asking the instance",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			s, err := open(cmd.Context(), a)
			if err != nil {
				return err
			}
			yes, _ := cmd.Flags().GetBool("yes")
			if err := s.guard(cmd.Context(), yes, "activations.deactivate", "deactivate "+args[0]); err != nil {
				return err
			}
			activation, err := s.object(cmd.Context(), http.MethodPost, "/v1/activations/"+url.PathEscape(args[0])+"/deactivate", nil, nil)
			if err != nil {
				return err
			}
			s.fields(activation, "id", "licenseId", "status", "deactivatedAt")
			a.Out.Result(activation)
			return nil
		},
	}
	yesFlag(deactivate)
	root.AddCommand(activationsList(a), deactivate, offlineCommand(a))
	return root
}

func activationsList(a *app.App) *cobra.Command {
	var license, status string
	var p paging
	cmd := &cobra.Command{
		Use:   "list",
		Short: "List the activations of a license (--license), of the product (--product) or of every product",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			s, err := open(cmd.Context(), a)
			if err != nil {
				return err
			}
			values := url.Values{}
			if ref := s.productContext(); ref != "" {
				id, err := s.productID(cmd.Context(), ref)
				if err != nil {
					return err
				}
				values.Set("productId", id)
			}
			for name, value := range map[string]string{"licenseId": license, "status": status} {
				if value != "" {
					values.Set(name, value)
				}
			}
			result, err := s.page(cmd.Context(), "/v1/activations", values, &p)
			if err != nil {
				return err
			}
			s.table(result, "id", "licenseId", "status", "hostname", "lastSeenAt")
			a.Out.Result(result)
			return nil
		},
	}
	cmd.Flags().StringVar(&license, "license", "", "only this license id")
	cmd.Flags().StringVar(&status, "status", "", "active or deactivated")
	p.bind(cmd)
	return cmd
}

func offlineCommand(a *app.App) *cobra.Command {
	root := &cobra.Command{Use: "offline", Short: "Answer activation, refresh and deactivation requests created by an instance without a network"}
	root.AddCommand(offlineAction(a, "activate", "<license>", "/v1/licenses/%s/offline-activations", "Upload an activation request and save the bundle for the instance"))
	root.AddCommand(offlineAction(a, "refresh", "<activation>", "/v1/activations/%s/offline-refresh", "Upload a refresh request and save the new bundle"))
	root.AddCommand(offlineAction(a, "deactivate", "<activation>", "/v1/activations/%s/offline-deactivations", "Upload a deactivation request; frees the place of the instance"))
	return root
}

func offlineAction(a *app.App, name string, target string, route string, short string) *cobra.Command {
	var requestFile, out string
	cmd := &cobra.Command{
		Use:   name + " " + target,
		Short: short,
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			data, err := readFile("--request", requestFile)
			if err != nil {
				return err
			}
			request := strings.TrimSpace(string(data))
			if request == "" {
				return &output.Error{Code: "invalid_flag", Message: requestFile + " is empty", Path: "--request"}
			}
			if name != "deactivate" && out == "" {
				return &output.Error{Code: "invalid_flag", Message: "--out is required: the bundle is written there", Path: "--out"}
			}
			s, err := open(cmd.Context(), a)
			if err != nil {
				return err
			}
			yes, _ := cmd.Flags().GetBool("yes")
			if err := s.guard(cmd.Context(), yes, operationName("activations", "offline-"+name), "offline "+name+" "+args[0]); err != nil {
				return err
			}
			path := strings.Replace(route, "%s", url.PathEscape(args[0]), 1)
			result, err := s.object(cmd.Context(), http.MethodPost, path, nil, map[string]any{"request": request})
			if err != nil {
				return err
			}
			if name == "deactivate" {
				s.fields(result, "id", "licenseId", "status")
				a.Out.Result(result)
				return nil
			}
			bundle, _ := result["bundle"].(string)
			if err := writeFile(out, []byte(bundle+"\n"), 0o600); err != nil {
				return err
			}
			summary := map[string]any{"activationId": result["activationId"], "renewAfter": result["renewAfter"], "out": out}
			s.fields(summary, "activationId", "renewAfter", "out")
			a.Out.Notice("copy %s to the instance and install it", out)
			a.Out.Result(summary)
			return nil
		},
	}
	yesFlag(cmd)
	cmd.Flags().StringVar(&requestFile, "request", "", "file with the request created by the instance")
	_ = cmd.MarkFlagRequired("request")
	cmd.Flags().StringVar(&out, "out", "", "file to write the bundle to")
	return cmd
}
