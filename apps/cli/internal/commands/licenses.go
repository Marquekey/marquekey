package commands

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/marquekey/marquekey/apps/cli/internal/api"
	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/output"

	"github.com/spf13/cobra"

	"marquekey.com/go/format"
)

func licensesCommand(a *app.App) *cobra.Command {
	root := &cobra.Command{Use: "licenses", Short: "Issue, change and inspect licenses"}
	root.AddCommand(
		licensesList(a), licensesGet(a), licensesCreate(a), licensesUpdate(a),
		licenseAction(a, "suspend", "Suspend a license: its instances stop at the next refresh"),
		licenseAction(a, "resume", "Resume a suspended license"),
		licenseAction(a, "revoke", "Revoke a license for good"),
		licenseAction(a, "rotate-key", "Replace the license key; the new key is shown once"),
		licenseAction(a, "send-key", "Email the license key to the contacts of the customer"),
		licensesDocument(a),
	)
	return root
}

func licensesList(a *app.App) *cobra.Command {
	var plan, customer, status, query string
	var p paging
	cmd := &cobra.Command{
		Use:   "list",
		Short: "List the licenses of the product (--product) or of every product",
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
			for name, value := range map[string]string{"planId": plan, "customerId": customer, "status": status, "q": query} {
				if value != "" {
					values.Set(name, value)
				}
			}
			result, err := s.page(cmd.Context(), "/v1/licenses", values, &p)
			if err != nil {
				return err
			}
			s.table(result, "id", "status", "planId", "customerId", "term", "keyPrefix")
			a.Out.Result(result)
			return nil
		},
	}
	cmd.Flags().StringVar(&plan, "plan", "", "only this plan id")
	cmd.Flags().StringVar(&customer, "customer", "", "only this customer id")
	cmd.Flags().StringVar(&status, "status", "", "active, suspended or revoked")
	cmd.Flags().StringVar(&query, "q", "", "search")
	p.bind(cmd)
	return cmd
}

func licensesGet(a *app.App) *cobra.Command {
	return &cobra.Command{
		Use:   "get <license>",
		Short: "Show a license with its effective features and limits",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			s, err := open(cmd.Context(), a)
			if err != nil {
				return err
			}
			license, err := s.object(cmd.Context(), http.MethodGet, "/v1/licenses/"+url.PathEscape(args[0]), nil, nil)
			if err != nil {
				return err
			}
			s.fields(license, "id", "status", "planId", "customerId", "productId", "term", "contractEndsAt", "keyPrefix", "overLimit")
			s.fields(sub(license, "effective"), "features", "limits", "maxActivations")
			a.Out.Result(license)
			return nil
		},
	}
}

func licensesCreate(a *app.App) *cobra.Command {
	var plan, customer, term, endsAt string
	var sendKey bool
	cmd := &cobra.Command{
		Use:   "create",
		Short: "Issue a license; the key is shown once",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			s, err := open(cmd.Context(), a)
			if err != nil {
				return err
			}
			yes, _ := cmd.Flags().GetBool("yes")
			if err := s.guard(cmd.Context(), yes, "licenses.create", "create a license"); err != nil {
				return err
			}
			body := map[string]any{"planId": plan, "customerId": customer}
			if term != "" {
				body["term"] = term
			}
			if endsAt != "" {
				body["contractEndsAt"] = endsAt
			}
			if sendKey {
				body["sendKey"] = true
			}
			result, err := s.object(cmd.Context(), http.MethodPost, "/v1/licenses", nil, body)
			if err != nil {
				return err
			}
			s.fields(sub(result, "license"), "id", "status", "term", "keyPrefix")
			s.fields(result, "licenseKey")
			a.Out.Notice("save the key now: it is not shown again")
			a.Out.Result(result)
			return nil
		},
	}
	yesFlag(cmd)
	cmd.Flags().StringVar(&plan, "plan", "", "plan id")
	cmd.Flags().StringVar(&customer, "customer", "", "customer id")
	_ = cmd.MarkFlagRequired("plan")
	_ = cmd.MarkFlagRequired("customer")
	cmd.Flags().StringVar(&term, "term", "", "fixed or perpetual (default: the term of the plan)")
	cmd.Flags().StringVar(&endsAt, "contract-ends-at", "", "end of the contract, RFC 3339 (fixed term)")
	cmd.Flags().BoolVar(&sendKey, "send-key", false, "email the key to the contacts of the customer")
	return cmd
}

func licensesUpdate(a *app.App) *cobra.Command {
	var plan, endsAt string
	cmd := &cobra.Command{
		Use:   "update <license>",
		Short: "Change the plan or the end of the contract of a license",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			body := map[string]any{}
			if plan != "" {
				body["planId"] = plan
			}
			if endsAt != "" {
				body["contractEndsAt"] = endsAt
			}
			if len(body) == 0 {
				return output.Fail("invalid_flag", "nothing to change: pass --plan or --contract-ends-at")
			}
			s, err := open(cmd.Context(), a)
			if err != nil {
				return err
			}
			yes, _ := cmd.Flags().GetBool("yes")
			if err := s.guard(cmd.Context(), yes, "licenses.update", "update license "+args[0]); err != nil {
				return err
			}
			license, err := s.object(cmd.Context(), http.MethodPatch, "/v1/licenses/"+url.PathEscape(args[0]), nil, body)
			if err != nil {
				return err
			}
			s.fields(license, "id", "status", "planId", "contractEndsAt")
			a.Out.Result(license)
			return nil
		},
	}
	yesFlag(cmd)
	cmd.Flags().StringVar(&plan, "plan", "", "plan id")
	cmd.Flags().StringVar(&endsAt, "contract-ends-at", "", "end of the contract, RFC 3339")
	return cmd
}

func licenseAction(a *app.App, name string, short string) *cobra.Command {
	cmd := &cobra.Command{
		Use:   name + " <license>",
		Short: short,
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			s, err := open(cmd.Context(), a)
			if err != nil {
				return err
			}
			yes, _ := cmd.Flags().GetBool("yes")
			if err := s.guard(cmd.Context(), yes, operationName("licenses", name), name+" license "+args[0]); err != nil {
				return err
			}
			result, err := s.object(cmd.Context(), http.MethodPost, "/v1/licenses/"+url.PathEscape(args[0])+"/"+name, nil, nil)
			if err != nil {
				return err
			}
			if license, nested := result["license"].(map[string]any); nested {
				s.fields(license, "id", "status", "keyPrefix")
				s.fields(result, "licenseKey", "sentTo")
			} else {
				s.fields(result, "id", "status", "suspensionReason")
			}
			if _, shown := result["licenseKey"]; shown {
				a.Out.Notice("save the key now: it is not shown again")
			}
			a.Out.Result(result)
			return nil
		},
	}
	yesFlag(cmd)
	return cmd
}

func (s *session) text(ctx context.Context, method string, path string) (string, error) {
	response, err := s.conn.Do(ctx, api.Request{Method: method, Path: path, Accept: "text/plain"})
	if err != nil {
		return "", err
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if err != nil {
		return "", output.Internal(err)
	}
	return strings.TrimSpace(string(data)), nil
}

func licensesDocument(a *app.App) *cobra.Command {
	var activation, bundleFile string
	var roots []string
	cmd := &cobra.Command{
		Use:   "document <license>",
		Short: "Decode and verify on this computer the bundle of an activation, or preview the document the license would sign",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			ctx := cmd.Context()
			s, err := open(ctx, a)
			if err != nil {
				return err
			}
			path := "/v1/licenses/" + url.PathEscape(args[0])
			if activation == "" && bundleFile == "" {
				preview, err := s.object(ctx, http.MethodGet, path+"/document", nil, nil)
				if err != nil {
					return err
				}
				a.Out.Notice("this is a preview computed by the server, not a signed document; pass --activation or --bundle to verify one here")
				a.Out.Human("%s", mustIndent(preview))
				a.Out.Result(map[string]any{"verified": false, "preview": preview})
				return nil
			}
			license, err := s.object(ctx, http.MethodGet, path, nil, nil)
			if err != nil {
				return err
			}
			productID, _ := license["productId"].(string)
			bundle, source, err := s.bundleOf(ctx, activation, bundleFile)
			if err != nil {
				return err
			}
			if len(roots) == 0 {
				if roots, err = s.rootsOf(ctx, productID); err != nil {
					return err
				}
			}
			result, err := verifyLocally(bundle, productID, roots, a.Now().Unix())
			if err != nil {
				return err
			}
			result["license"], result["source"] = args[0], source
			a.Out.Human("%s", mustIndent(result))
			a.Out.Result(result)
			return nil
		},
	}
	cmd.Flags().StringVar(&activation, "activation", "", "download the current bundle of this activation and verify it")
	cmd.Flags().StringVar(&bundleFile, "bundle", "", "verify the bundle in this file")
	cmd.Flags().StringArrayVar(&roots, "root", nil, "public key (mk_pub_...) to trust instead of the roots of the product (repeatable)")
	return cmd
}

func (s *session) bundleOf(ctx context.Context, activation string, file string) (string, string, error) {
	if file != "" {
		data, err := readFile("--bundle", file)
		return strings.TrimSpace(string(data)), file, err
	}
	bundle, err := s.text(ctx, http.MethodPost, "/v1/activations/"+url.PathEscape(activation)+"/bundle")
	return bundle, "activation " + activation, err
}

func (s *session) rootsOf(ctx context.Context, productID string) ([]string, error) {
	mode, err := s.effectiveMode(ctx)
	if err != nil {
		return nil, err
	}
	keys, err := s.object(ctx, http.MethodGet, "/v1/products/"+url.PathEscape(productID)+"/public-keys", nil, nil)
	if err != nil {
		return nil, err
	}
	key, _ := sub(keys, mode)["publicKey"].(string)
	if key == "" {
		return nil, (&output.Error{Code: "local_error", Message: "the product has no root in " + mode + " mode to verify against"}).
			WithNext(output.Next{Command: s.app.Name + " licenses document <license> --root <mk_pub_...>", Reason: "pass the public key to trust"})
	}
	return []string{key}, nil
}

func verifyLocally(bundle string, productID string, roots []string, now int64) (map[string]any, error) {
	verified, err := format.VerifyBundle(bundle, format.BundleOptions{Product: productID, Roots: roots, Now: now})
	if err != nil {
		code := "local_error"
		var typed *format.Error
		if errors.As(err, &typed) {
			code = string(typed.Code)
		}
		return nil, &output.Error{Code: code, Message: "the bundle does not verify against the trusted root: " + err.Error()}
	}
	claims := map[string]any{}
	if data, err := json.Marshal(verified.License); err == nil {
		_ = json.Unmarshal(data, &claims)
	}
	return map[string]any{
		"verified": true, "status": string(verified.Status), "reason": string(verified.Reason), "graceUntil": verified.GraceUntil,
		"warnings": verified.Warnings, "roots": roots, "claims": claims,
	}, nil
}
