package mcp

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/output"

	"github.com/spf13/cobra"
)

type Registration struct {
	Client  string `json:"client"`
	Where   string `json:"where"`
	Command string `json:"command,omitempty"`
	Config  any    `json:"config,omitempty"`
}

func serverArgs(a *app.App, allowLive bool, dir string) []string {
	args := append([]string{"mcp"}, a.ContextFlags()...)
	if allowLive {
		args = append(args, "--allow-live")
	}
	if dir != "" {
		args = append(args, "--dir", dir)
	}
	return args
}

func quoteArgs(args []string) string {
	quoted := []string{}
	for _, arg := range args {
		if strings.ContainsAny(arg, " '\"$\\") {
			arg = shellQuote(arg)
		}
		quoted = append(quoted, arg)
	}
	return strings.Join(quoted, " ")
}

func Registrations(a *app.App, executable string, dir string, allowLive bool) []Registration {
	name := a.Name
	args := serverArgs(a, allowLive, "")
	desktop := map[string]any{"mcpServers": map[string]any{name: map[string]any{"command": executable, "args": serverArgs(a, allowLive, dir)}}}
	return []Registration{
		{Client: "Claude Code", Where: "run in a terminal; add --scope project to share it in .mcp.json", Command: "claude mcp add " + name + " -- " + name + " " + quoteArgs(args)},
		{Client: "Cursor", Where: ".cursor/mcp.json of the repository, or ~/.cursor/mcp.json", Config: map[string]any{"mcpServers": map[string]any{name: map[string]any{"command": name, "args": args}}}},
		{Client: "VS Code", Where: ".vscode/mcp.json of the repository", Config: map[string]any{"servers": map[string]any{name: map[string]any{"type": "stdio", "command": name, "args": args}}}},
		{Client: "Claude Desktop", Where: "claude_desktop_config.json; it does not read your PATH nor start in the project folder", Config: desktop},
	}
}

func installCommand(a *app.App) *cobra.Command {
	var print, allowLive bool
	command := &cobra.Command{
		Use:         "install",
		Short:       "Print how to register the MCP server in Claude Code, Cursor, VS Code and Claude Desktop, without editing their configuration",
		Args:        cobra.NoArgs,
		Annotations: map[string]string{"output": output.KindDocument},
		RunE: func(cmd *cobra.Command, _ []string) error {
			if !print {
				return &output.Error{Code: string(output.CodeInvalidFlag), Message: "install only prints the registration; it never edits the configuration of a client", Exit: 2,
					Next: []output.Next{{Command: a.Name + " mcp install --print", Reason: "print the registration for each client"}}}
			}
			executable, err := os.Executable()
			if err != nil {
				executable = a.Name
			}
			dir, err := os.Getwd()
			if err != nil {
				return output.Internal(err)
			}
			registrations := Registrations(a, executable, filepath.Clean(dir), allowLive)
			if a.Out.JSON {
				a.Out.Result(map[string]any{"clients": registrations})
				return nil
			}
			for _, registration := range registrations {
				fmt.Fprintf(a.Stdout, "%s (%s):\n", registration.Client, registration.Where)
				if registration.Command != "" {
					fmt.Fprintf(a.Stdout, "  %s\n\n", registration.Command)
					continue
				}
				encoded, _ := json.MarshalIndent(registration.Config, "  ", "  ")
				fmt.Fprintf(a.Stdout, "  %s\n\n", encoded)
			}
			return nil
		},
	}
	command.Flags().BoolVar(&print, "print", false, "print the registration for each client")
	command.Flags().BoolVar(&allowLive, "allow-live", false, "register the server with writes in live mode allowed")
	return command
}
