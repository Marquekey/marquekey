package main

import (
	"context"
	"io"
	"os"
	"os/signal"
	"regexp"
	"strings"
	"syscall"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/api"
	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/auth"
	"github.com/marquekey/marquekey/apps/cli/internal/brand"
	"github.com/marquekey/marquekey/apps/cli/internal/codegen"
	"github.com/marquekey/marquekey/apps/cli/internal/commands"
	"github.com/marquekey/marquekey/apps/cli/internal/completion"
	"github.com/marquekey/marquekey/apps/cli/internal/conformance"
	"github.com/marquekey/marquekey/apps/cli/internal/contexts"
	"github.com/marquekey/marquekey/apps/cli/internal/dev"
	"github.com/marquekey/marquekey/apps/cli/internal/initcmd"
	"github.com/marquekey/marquekey/apps/cli/internal/listen"
	"github.com/marquekey/marquekey/apps/cli/internal/mcp"
	"github.com/marquekey/marquekey/apps/cli/internal/output"
	"github.com/marquekey/marquekey/apps/cli/internal/update"

	"github.com/spf13/cobra"
)

var version = "0.0.0-dev"

type terminals struct {
	stdinFd int
	stdin   bool
	stdout  bool
	stderr  bool
}

func main() {
	update.CleanOld()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	tty := terminals{
		stdinFd: int(os.Stdin.Fd()),
		stdin:   app.IsTerminal(os.Stdin),
		stdout:  app.IsTerminal(os.Stdout),
		stderr:  app.IsTerminal(os.Stderr),
	}
	code := run(ctx, os.Args, os.Getenv, os.Stdin, os.Stdout, os.Stderr, tty)
	stop()
	os.Exit(code)
}

func newApp(args []string, getenv func(string) string, stdin io.Reader, stdout io.Writer, stderr io.Writer, tty terminals) *app.App {
	return &app.App{
		Name:      brand.Name,
		Prefix:    brand.EnvPrefix,
		Version:   version,
		Stdin:     stdin,
		Stdout:    stdout,
		Stderr:    stderr,
		StdinFd:   tty.stdinFd,
		StdinTTY:  tty.stdin,
		StdoutTTY: tty.stdout,
		StderrTTY: tty.stderr,
		Getenv:    getenv,
		Now:       time.Now,
		Out:       &output.Printer{Stdout: stdout, Stderr: stderr},
	}
}

func outputKind(cmd *cobra.Command) string {
	for current := cmd; current != nil; current = current.Parent() {
		if kind, ok := current.Annotations["output"]; ok {
			return kind
		}
	}
	return output.KindDocument
}

func newRoot(a *app.App, args []string) *cobra.Command {
	root := &cobra.Command{
		Use:           a.Name,
		Short:         "Sell and manage software licenses from the terminal",
		Version:       a.Version,
		SilenceErrors: true,
		SilenceUsage:  true,
		PersistentPreRunE: func(cmd *cobra.Command, args []string) error {
			a.CommandPath = append(strings.Fields(cmd.CommandPath())[1:], args...)
			a.Flags.JSONSet = cmd.Flags().Changed("json")
			a.SetOutputKind(outputKind(cmd))
			return nil
		},
	}
	root.SuggestionsMinimumDistance = 2
	root.SetVersionTemplate("{{.Name}} {{.Version}}\n")
	flags := root.PersistentFlags()
	flags.BoolVar(&a.Flags.JSON, "json", false, "write JSON (the default when stdout is not a terminal; --json=false forces text)")
	flags.StringVar(&a.Flags.Profile, "profile", "", "profile to use instead of the active one")
	flags.StringVar(&a.Flags.Product, "product", "", "product (slug or id)")
	flags.StringVar(&a.Flags.Mode, "mode", "", "mode: test or live")
	flags.BoolVar(&a.Flags.Debug, "debug", false, "print requests and responses to stderr, with credentials hidden")
	completer := completion.New(a)
	api.Complete = func(resource string, path string, source api.CompletionSource) cobra.CompletionFunc {
		return completer.Resource(resource, completion.Source{Path: path, Value: source.Value, Label: source.Label, Description: source.Description, Params: source.Params})
	}
	generated := api.Command()
	if api.WantsOperations(args) {
		_ = api.AddOperations(generated, a, func(ctx context.Context) (api.Caller, error) {
			conn, _, err := contexts.Connect(ctx, a)
			return conn, err
		}, func(ctx context.Context, caller api.Caller, action string, writesLive bool) error {
			conn, ok := caller.(*auth.Connection)
			if !ok {
				return nil
			}
			return commands.ConfirmLiveWrite(ctx, a, conn, action, writesLive)
		})
	}
	loginAlias := auth.LoginCommand(a)
	loginAlias.Short = "Same as auth login"
	root.AddCommand(auth.Command(a), loginAlias, generated, commandsCommand(a), codegen.Command(a), conformance.Command(a), dev.Command(a), initcmd.Command(a), completion.Command(a))
	root.AddCommand(commands.All(a)...)
	root.AddCommand(listen.Command(a), listen.TriggerCommand(a), mcp.Command(a), update.Command(a))
	root.CompletionOptions.DisableDefaultCmd = true
	rejectUnknownSubcommands(root)
	registerCompletions(root, completer)
	auth.AfterLogin = completion.Offer
	return root
}

const groupAnnotation = "group"

func rejectUnknownSubcommands(command *cobra.Command) {
	for _, child := range command.Commands() {
		rejectUnknownSubcommands(child)
	}
	if !command.HasParent() || command.Runnable() || !command.HasSubCommands() {
		return
	}
	if command.Annotations == nil {
		command.Annotations = map[string]string{}
	}
	command.Annotations[groupAnnotation] = "true"
	command.SuggestionsMinimumDistance = 2
	command.RunE = func(cmd *cobra.Command, args []string) error {
		if len(args) == 0 {
			return cmd.Help()
		}
		return &output.Error{
			Code:        "invalid_flag",
			Message:     "unknown command " + args[0] + " for " + cmd.CommandPath(),
			Suggestions: cmd.SuggestionsFor(args[0]),
			Next:        []output.Next{{Command: cmd.CommandPath() + " --help", Reason: "see the commands of this group"}},
		}
	}
}

func registerCompletions(root *cobra.Command, c *completion.Completer) {
	_ = root.RegisterFlagCompletionFunc("profile", func(*cobra.Command, []string, string) ([]cobra.Completion, cobra.ShellCompDirective) {
		return c.Profiles(), cobra.ShellCompDirectiveNoFileComp
	})
	_ = root.RegisterFlagCompletionFunc("mode", func(*cobra.Command, []string, string) ([]cobra.Completion, cobra.ShellCompDirective) {
		return []cobra.Completion{contexts.ModeTest, contexts.ModeLive}, cobra.ShellCompDirectiveNoFileComp
	})
}

var unknownCommand = regexp.MustCompile(`^unknown command "([^"]*)"`)

func usageError(root *cobra.Command, a *app.App, err error) *output.Error {
	typed := &output.Error{Code: "invalid_flag", Message: err.Error()}
	if match := unknownCommand.FindStringSubmatch(err.Error()); match != nil {
		typed.Message = "unknown command " + match[1]
		typed.Suggestions = root.SuggestionsFor(match[1])
	}
	typed.Next = []output.Next{{Command: a.Name + " --help", Reason: "see the commands and flags"}}
	return typed
}

func hasExplicitJSON(args []string) (bool, bool) {
	for _, arg := range args {
		switch arg {
		case "--json", "--json=true":
			return true, true
		case "--json=false":
			return false, true
		}
	}
	return false, false
}

func run(ctx context.Context, args []string, getenv func(string) string, stdin io.Reader, stdout io.Writer, stderr io.Writer, tty terminals) int {
	a := newApp(args, getenv, stdin, stdout, stderr, tty)
	root := newRoot(a, args[1:])
	root.SetArgs(args[1:])
	root.SetIn(stdin)
	root.SetOut(stdout)
	root.SetErr(stderr)
	err := root.ExecuteContext(ctx)
	if err == nil {
		return 0
	}
	if status, ok := output.As[output.ExitStatus](err); ok {
		return status.Code
	}
	if a.Out.Kind == "" {
		a.Flags.JSON, a.Flags.JSONSet = hasExplicitJSON(args[1:])
		a.SetOutputKind(output.KindDocument)
	}
	if ctx.Err() != nil {
		return a.Out.Fail(&output.Error{Code: "interrupted", Message: "interrupted"})
	}
	if typed, ok := output.As[*output.Error](err); ok {
		return a.Out.Fail(typed)
	}
	return a.Out.Fail(usageError(root, a, err))
}
