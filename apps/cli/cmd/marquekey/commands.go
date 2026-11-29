package main

import (
	"fmt"
	"sort"
	"strings"

	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/mcp"

	"github.com/spf13/cobra"
	"github.com/spf13/pflag"
)

type flagInfo struct {
	Name        string `json:"name"`
	Shorthand   string `json:"shorthand,omitempty"`
	Type        string `json:"type"`
	Default     string `json:"default"`
	Description string `json:"description"`
}

type commandInfo struct {
	Path            string     `json:"path"`
	Usage           string     `json:"usage"`
	Description     string     `json:"description"`
	Flags           []flagInfo `json:"flags"`
	RequiresSession bool       `json:"requiresSession"`
	OperationID     string     `json:"operationId,omitempty"`
	Output          string     `json:"output"`
}

type commandTree struct {
	GlobalFlags []flagInfo    `json:"globalFlags"`
	Commands    []commandInfo `json:"commands"`
	MCP         mcp.Catalog   `json:"mcp"`
}

func flagsOf(set *pflag.FlagSet) []flagInfo {
	list := []flagInfo{}
	set.VisitAll(func(flag *pflag.Flag) {
		if flag.Hidden || flag.Name == "help" {
			return
		}
		list = append(list, flagInfo{Name: flag.Name, Shorthand: flag.Shorthand, Type: flag.Value.Type(), Default: flag.DefValue, Description: flag.Usage})
	})
	return list
}

func describeTree(root *cobra.Command) commandTree {
	tree := commandTree{GlobalFlags: flagsOf(root.PersistentFlags()), Commands: []commandInfo{}}
	pending := root.Commands()
	for len(pending) > 0 {
		command := pending[0]
		pending = append(pending[1:], command.Commands()...)
		if command.Hidden || command.Name() == "help" || !command.Runnable() || command.Annotations[groupAnnotation] != "" {
			continue
		}
		path := strings.TrimPrefix(command.CommandPath(), root.Name()+" ")
		tree.Commands = append(tree.Commands, commandInfo{
			Path:            path,
			Usage:           strings.TrimPrefix(command.UseLine(), root.Name()+" "),
			Description:     command.Short,
			Flags:           flagsOf(command.NonInheritedFlags()),
			RequiresSession: command.Annotations["session"] == "true",
			OperationID:     command.Annotations["operationId"],
			Output:          outputKind(command),
		})
	}
	sort.Slice(tree.Commands, func(i, j int) bool { return tree.Commands[i].Path < tree.Commands[j].Path })
	return tree
}

func commandsCommand(a *app.App) *cobra.Command {
	return &cobra.Command{
		Use:   "commands",
		Short: "Print every command, curated and generated, with its flags and output form",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			tree := describeTree(cmd.Root())
			server, err := mcp.NewServer(a, mcp.Options{})
			if err != nil {
				return err
			}
			tree.MCP = server.Catalog()
			if a.Out.JSON {
				a.Out.Result(tree)
				return nil
			}
			for _, command := range tree.Commands {
				fmt.Fprintf(a.Stdout, "%-50s %s\n", command.Path, command.Description)
			}
			return nil
		},
	}
}
