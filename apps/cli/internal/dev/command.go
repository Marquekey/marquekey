package dev

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"

	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/contexts"
	"github.com/marquekey/marquekey/apps/cli/internal/dev/server"
	"github.com/marquekey/marquekey/apps/cli/internal/output"

	"github.com/spf13/cobra"
	"github.com/spf13/pflag"

	"marquekey.com/go/format"
)

const (
	DefaultProduct  = "prod_dev"
	storageFileName = "license.json"
)

var unsafePathCharacters = regexp.MustCompile(`[^A-Za-z0-9_-]`)

func defaultDataDir(product string) string {
	return filepath.Join(contexts.DirName, unsafePathCharacters.ReplaceAllString(product, "_"))
}

func resolveProduct(a *app.App) (string, error) {
	if a.Flags.Product != "" {
		return a.Flags.Product, nil
	}
	folder, err := contexts.Open(a)
	if err != nil {
		return "", err
	}
	if folder.Saved != nil && folder.Saved.Product != "" {
		return folder.Saved.Product, nil
	}
	return DefaultProduct, nil
}

type storedLicense struct {
	Data string `json:"data"`
}

type storedState struct {
	Product  string `json:"product"`
	Identity struct {
		X string `json:"x"`
	} `json:"identity"`
}

func instanceFromStorage(a *app.App, dataDir string, product string) (string, error) {
	path := filepath.Join(dataDir, storageFileName)
	if !filepath.IsAbs(path) && a.Dir != "" {
		path = filepath.Join(a.Dir, path)
	}
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return "", (&output.Error{Code: "local_error", Message: "there is no development storage in " + path}).WithNext(
			output.Next{Command: a.Name + " dev sign --instance <jkt>", Reason: "bind the license to an instance id"},
			output.Next{Command: a.Name + " dev sign --data-dir <dir>", Reason: "read the instance from the storage your app uses"},
		)
	}
	if err != nil {
		return "", output.Internal(err)
	}
	stored, state := storedLicense{}, storedState{}
	if json.Unmarshal(data, &stored) != nil || json.Unmarshal([]byte(stored.Data), &state) != nil {
		return "", output.Fail("local_error", "%s is not a license storage file", path)
	}
	if state.Product != product {
		return "", output.Fail("local_error", "%s belongs to product %s, not %s", path, state.Product, product)
	}
	public, err := format.JWK{Kty: "OKP", Crv: "Ed25519", X: state.Identity.X}.PublicKey()
	if err != nil {
		return "", output.Fail("local_error", "%s has an invalid instance identity", path)
	}
	return format.Thumbprint(public)
}

func licenseFlags(flags *pflag.FlagSet, options *Options, stateUsage string) {
	flags.StringVar(&options.Plan, "plan", "plan_dev", "plan id written in the license")
	flags.StringSliceVar(&options.Features, "features", nil, "features, comma separated or repeated")
	flags.StringArrayVar(&options.Limits, "limit", nil, "limit as key=value (repeatable)")
	flags.StringVar(&options.Meta, "meta", "", "metadata as a JSON object")
	flags.StringVar(&options.Expires, "expires", "30d", "document lifetime (s, m, h or d; at most 30d)")
	flags.StringVar(&options.Grace, "grace", "7d", "grace after expiry (s, m, h or d)")
	flags.StringVar(&options.Term, "term", format.TermSubscription, "term: subscription, perpetual, trial or fixed")
	flags.StringVar(&options.State, "state", StateValid, stateUsage)
}

func signCommand(a *app.App) *cobra.Command {
	options := Options{}
	var dataDir string
	cmd := &cobra.Command{
		Use:         "sign",
		Short:       "Print a license bundle signed by this computer's development root",
		Args:        cobra.NoArgs,
		Annotations: map[string]string{"output": output.KindText},
		RunE: func(cmd *cobra.Command, _ []string) error {
			product, err := resolveProduct(a)
			if err != nil {
				return err
			}
			options.Product = product
			if options.Instance == "" {
				if dataDir == "" {
					dataDir = defaultDataDir(product)
				}
				if options.Instance, err = instanceFromStorage(a, dataDir, product); err != nil {
					return err
				}
			}
			root, err := OpenRoot(a)
			if err != nil {
				return err
			}
			signed, err := root.Sign(options, a.Now().Unix())
			if err != nil {
				return err
			}
			if root.Created {
				a.Out.Notice("Created the development root in %s; it never leaves this computer.", root.Path)
			}
			a.Out.Notice("Development public key (devPublicKey, development builds only): %s", root.PublicKey)
			a.Out.Human("%s", signed.Bundle)
			a.Out.Result(signed)
			return nil
		},
	}
	flags := cmd.Flags()
	licenseFlags(flags, &options, "state at signing time: valid, grace or expired")
	flags.StringVar(&options.Instance, "instance", "", "instance id (jkt) the license is bound to")
	flags.StringVar(&dataDir, "data-dir", "", "SDK storage folder to read the instance from when --instance is missing (default .marquekey/<product>)")
	return cmd
}

func Command(a *app.App) *cobra.Command {
	options := Options{}
	serve := serveOptions{}
	cmd := &cobra.Command{
		Use:   "dev",
		Short: "Run a local license server on this computer and sign development licenses, without an account",
		Long: "Runs a license server on " + LocalServer + " (loopback only) that activates, refreshes and deactivates with the development root of this computer. " +
			"The license key is the same on every start, and the activations are kept in " + server.FileName + " until --reset.",
		Args:        cobra.NoArgs,
		Annotations: map[string]string{"output": output.KindNDJSON},
		RunE: func(cmd *cobra.Command, _ []string) error {
			return runServer(cmd.Context(), a, options, serve)
		},
	}
	flags := cmd.Flags()
	licenseFlags(flags, &options, "valid, grace or expired (documents signed with those dates) or revoked (refresh answers revoked)")
	flags.IntVar(&serve.port, "port", server.DefaultPort, "port on 127.0.0.1 (0 picks a free one)")
	flags.BoolVar(&serve.reset, "reset", false, "delete the saved activations before starting")
	flags.BoolVar(&serve.instanceLimitReached, "instance-limit-reached", false, "answer instance_limit_reached to new activations")
	flags.BoolVar(&serve.serverDown, "server-down", false, "answer 503 to every instance request, to test the grace")
	flags.Int64Var(&serve.clockSkew, "clock-skew", 0, "seconds added to the server clock (serverTime and signing)")
	cmd.AddCommand(signCommand(a))
	return cmd
}
