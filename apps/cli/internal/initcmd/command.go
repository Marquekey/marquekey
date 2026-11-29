package initcmd

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/marquekey/marquekey/apps/cli/internal/api"
	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/contexts"
	"github.com/marquekey/marquekey/apps/cli/internal/dev"
	"github.com/marquekey/marquekey/apps/cli/internal/output"

	"github.com/spf13/cobra"
)

var Runner = func(dir string, command []string, stdout *os.File, stderr *os.File) error {
	process := exec.Command(command[0], command[1:]...)
	process.Dir, process.Stdout, process.Stderr = dir, stderr, stderr
	return process.Run()
}

type Result struct {
	Lang    string    `json:"lang"`
	Kind    string    `json:"kind"`
	Product string    `json:"product"`
	Source  string    `json:"source"`
	DryRun  bool      `json:"dryRun"`
	Changes []*Change `json:"changes"`
	Install []string  `json:"install,omitempty"`
	Next    []string  `json:"next"`
}

type options struct {
	yes       bool
	dryRun    bool
	lang      string
	kind      string
	codegen   bool
	noInstall bool
}

type product struct {
	ID     string `json:"id"`
	Slug   string `json:"slug"`
	Name   string `json:"name"`
	SrcURL string `json:"srcUrl"`
}

type publicKeys struct {
	Test *struct {
		PublicKey string `json:"publicKey"`
	} `json:"test"`
}

func Command(a *app.App) *cobra.Command {
	opts := options{}
	cmd := &cobra.Command{
		Use:   "init",
		Short: "Add the Marquekey SDK to this project: dependency, license module, development key and a gate example",
		Long: "Detects the language and framework of the current folder, shows every change as a unified diff and applies the ones you accept. " +
			"Without credentials it wires the local development root (marquekey dev) and never writes an environment file.",
		Args: cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			return run(cmd.Context(), a, opts)
		},
	}
	flags := cmd.Flags()
	flags.BoolVar(&opts.yes, "yes", false, "apply every change without asking")
	flags.BoolVar(&opts.dryRun, "dry-run", false, "only show the diff")
	flags.StringVar(&opts.lang, "lang", "", "force the language: ts or go")
	flags.StringVar(&opts.kind, "kind", "", "force the kind of app: server, cli, desktop or react")
	flags.BoolVar(&opts.codegen, "codegen", false, "add the codegen script (package.json) or //go:generate line")
	flags.BoolVar(&opts.noInstall, "no-install", false, "do not run the dependency command, only print it")
	return cmd
}

func workingDir(a *app.App) (string, error) {
	if a.Dir != "" {
		return a.Dir, nil
	}
	dir, err := os.Getwd()
	if err != nil {
		return "", output.Internal(err)
	}
	return dir, nil
}

func notDetected(message string) *output.Error {
	return (&output.Error{Code: "project_not_detected", Message: message}).WithNext(
		output.Next{Command: "marquekey init --lang ts|go --kind server|cli|desktop|react", Reason: "say what this project is"},
	)
}

func choose(a *app.App, question string, labels []string) (int, error) {
	if len(labels) == 1 {
		return 0, nil
	}
	var menu strings.Builder
	menu.WriteString(question + "\n")
	for index, label := range labels {
		fmt.Fprintf(&menu, "  %d) %s\n", index+1, label)
	}
	menu.WriteString("number:")
	answer, err := a.Ask(menu.String())
	if err != nil {
		return 0, err
	}
	number, convErr := strconv.Atoi(answer)
	if convErr != nil || number < 1 || number > len(labels) {
		return 0, output.Fail("invalid_flag", "%q is not one of the options", answer)
	}
	return number - 1, nil
}

func detect(a *app.App, dir string, opts options) (*Project, error) {
	lang := ""
	if opts.lang != "" {
		if lang = normalizeLang(opts.lang); lang == "" {
			return nil, output.Fail("invalid_flag", "--lang must be ts or go")
		}
	}
	if opts.kind != "" && opts.kind != KindServer && opts.kind != KindCLI && opts.kind != KindDesktop && opts.kind != KindReact {
		return nil, output.Fail("invalid_flag", "--kind must be server, cli, desktop or react")
	}
	pkg, source, err := loadPackage(dir)
	if err != nil {
		return nil, output.Fail("local_error", "%s is not valid JSON: %v", filepath.Join(dir, "package.json"), err)
	}
	goMod, hasGoMod := readFile(filepath.Join(dir, "go.mod"))
	found := candidates(dir, pkg, goMod, hasGoMod, lang, opts.kind)
	if len(found) == 0 {
		return nil, notDetected("there is no package.json or go.mod in " + dir + " that init knows how to wire")
	}
	chosen := found[0]
	if len(found) > 1 {
		labels := make([]string, len(found))
		for index, candidate := range found {
			labels[index] = candidate.Label()
		}
		index, err := choose(a, "This folder matches more than one project:", labels)
		if err != nil {
			return nil, notDetected("this folder matches more than one project (" + strings.Join(labels, ", ") + ")")
		}
		chosen = found[index]
	}
	project := &Project{Candidate: chosen}
	project.fill(dir, pkg, source, goMod)
	return project, nil
}

func fetchProduct(ctx context.Context, a *app.App, client *api.Client, wanted string) (*product, error) {
	var page struct {
		Data []product `json:"data"`
	}
	if err := client.Call(ctx, api.Request{Method: "GET", Path: "/v1/products", Query: url.Values{"limit": {"100"}}}, &page); err != nil {
		return nil, err
	}
	candidates := page.Data
	if wanted != "" {
		candidates = nil
		for _, item := range page.Data {
			if item.ID == wanted || item.Slug == wanted {
				candidates = append(candidates, item)
			}
		}
		if len(candidates) == 0 {
			return nil, (&output.Error{Code: "invalid_flag", Message: "there is no product " + wanted}).WithNext(output.Next{Command: a.Name + " products list", Reason: "see the products"})
		}
	}
	if len(candidates) == 0 {
		return nil, (&output.Error{Code: "local_error", Message: "this account has no products"}).WithNext(output.Next{Command: a.Name + " products create", Reason: "create the first product"})
	}
	labels := make([]string, len(candidates))
	for index, item := range candidates {
		labels[index] = item.Name + " (" + item.Slug + ")"
	}
	index, err := choose(a, "Which product is this app licensed under?", labels)
	if err != nil {
		return nil, (&output.Error{Code: "confirmation_required", Message: "this account has several products; pass --product"}).WithNext(output.Next{Command: a.Name + " init --product <slug>", Reason: "choose the product"})
	}
	return &candidates[index], nil
}

func settingsFor(ctx context.Context, a *app.App, opts options) (Settings, string, error) {
	root, err := dev.OpenRoot(a)
	if err != nil {
		return Settings{}, "", err
	}
	settings := Settings{DevPublicKey: root.PublicKey, Codegen: opts.codegen}
	conn, _, connectErr := contexts.Connect(ctx, a)
	if connectErr != nil {
		typed, ok := output.As[*output.Error](connectErr)
		if !ok || typed.Code != "credential_missing" {
			return Settings{}, "", connectErr
		}
		if !opts.yes && a.CanPrompt() {
			proceed, err := a.Confirm("You are not signed in. Continue with the local development license server (marquekey dev)?", true)
			if err != nil {
				return Settings{}, "", err
			}
			if !proceed {
				return Settings{}, "", connectErr
			}
		}
		settings.DevMode = true
		settings.Product = a.Flags.Product
		if settings.Product == "" {
			settings.Product = dev.DefaultProduct
		}
		settings.Server = dev.LocalServer
		a.Out.Warn("dev_mode", "not signed in: wired the local development server ("+a.Name+" dev) with an empty public key (the SDK stays unlicensed outside the development build); after "+a.Name+" auth login, set the product and public key in the license module to the ones from the dashboard")
		return settings, "dev", nil
	}
	client := conn.Client
	chosen, err := fetchProduct(ctx, a, client, a.Out.Context.Product)
	if err != nil {
		return Settings{}, "", err
	}
	var keys publicKeys
	if err := client.JSON(ctx, "GET", "/v1/products/"+url.PathEscape(chosen.ID)+"/public-keys", nil, &keys); err != nil {
		return Settings{}, "", err
	}
	if keys.Test == nil || keys.Test.PublicKey == "" {
		return Settings{}, "", (&output.Error{Code: "local_error", Message: "the test mode of " + chosen.Slug + " has no root yet"}).WithNext(
			output.Next{Command: a.Name + " products get " + chosen.Slug, Reason: "check the product"})
	}
	settings.Product, settings.PublicKey = chosen.ID, keys.Test.PublicKey
	settings.Server = chosen.SrcURL
	if settings.Server == "" {
		settings.Server = conn.Target.Origin
	}
	return settings, "test", nil
}
