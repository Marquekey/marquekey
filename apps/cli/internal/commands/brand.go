package commands

import (
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"

	"github.com/marquekey/marquekey/apps/cli/internal/api"
	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/output"

	"github.com/spf13/cobra"
)

func brandCommand(a *app.App) *cobra.Command {
	root := &cobra.Command{Use: "brand", Short: "Sign the brand bundles of your resellers"}
	root.AddCommand(brandSign(a))
	return root
}

const rootSignatureRequired = "distribution_root_signature_required"

func rootSignatureError(a *app.App, failure *output.Error, brandID string, out string) error {
	target := filepath.Join(filepath.Dir(out), brandID+"-request.json")
	if out == "" {
		target = brandID + "-request.json"
	}
	if err := writeFile(target, append(failure.Request, '\n'), 0o644); err != nil {
		return err
	}
	failure.Message = failure.Message + "; the request to sign is in " + target
	failure.Next = []output.Next{{
		Command: a.Name + " brand sign " + brandID + " --document <file with the signed token>",
		Reason:  "paste " + target + " in Sign a brand of the root app, save the signature and send it back",
	}}
	return failure
}

func brandSign(a *app.App) *cobra.Command {
	var out, expiresAt, document string
	cmd := &cobra.Command{
		Use:   "sign <brandId>",
		Short: "Sign the current version of a reseller brand and download the .zip with the brand bundle and its assets",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			s, err := open(cmd.Context(), a)
			if err != nil {
				return err
			}
			yes, _ := cmd.Flags().GetBool("yes")
			if err := s.guard(cmd.Context(), yes, "distribution.signBrand", "sign brand "+args[0]); err != nil {
				return err
			}
			body := map[string]any{}
			if expiresAt != "" {
				body["expiresAt"] = expiresAt
			}
			if document != "" {
				data, err := readFile("--document", document)
				if err != nil {
					return err
				}
				body["document"] = strings.TrimSpace(string(data))
			}
			id := url.PathEscape(args[0])
			signed, err := s.object(cmd.Context(), http.MethodPost, "/v1/distribution/brands/"+id+"/sign", nil, body)
			if failure, ok := output.As[*output.Error](err); ok && failure.Code == rootSignatureRequired && len(failure.Request) > 0 {
				return rootSignatureError(a, failure, args[0], out)
			}
			if err != nil {
				return err
			}
			query := url.Values{}
			if version, ok := signed["version"].(float64); ok {
				query.Set("version", fmt.Sprintf("%d", int(version)))
			}
			response, err := s.conn.Do(cmd.Context(), api.Request{Method: http.MethodGet, Path: "/v1/distribution/brands/" + id + "/bundle", Query: query})
			if err != nil {
				return err
			}
			defer response.Body.Close()
			data, err := io.ReadAll(response.Body)
			if err != nil {
				return output.Fail("local_error", "cannot read the bundle: %v", err)
			}
			target := out
			if target == "" {
				target = fmt.Sprintf("%s-v%v.zip", args[0], signed["version"])
			}
			if err := writeFile(target, data, 0o644); err != nil {
				return err
			}
			summary := map[string]any{"brandId": signed["brandId"], "version": signed["version"], "issuer": signed["issuer"], "expiresAt": signed["expiresAt"], "out": target}
			s.fields(summary, "brandId", "version", "issuer", "expiresAt", "out")
			a.Out.Result(summary)
			return nil
		},
	}
	yesFlag(cmd)
	cmd.Flags().StringVar(&out, "out", "", "file to write the .zip to (default <brandId>-v<version>.zip)")
	cmd.Flags().StringVar(&expiresAt, "expires-at", "", "expiry of the brand, RFC 3339; defaults to the expiry of the issuer certificate")
	cmd.Flags().StringVar(&document, "document", "", "file with the brand token signed in the root app, for issuers whose key stays there")
	return cmd
}
