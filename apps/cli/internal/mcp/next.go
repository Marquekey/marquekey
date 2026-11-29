package mcp

import (
	"slices"
	"strings"

	"github.com/marquekey/marquekey/apps/cli/internal/output"
)

const ForUser = "user"

type Next struct {
	Tool      string         `json:"tool,omitempty"`
	Arguments map[string]any `json:"arguments,omitempty"`
	Command   string         `json:"command,omitempty"`
	URL       string         `json:"url,omitempty"`
	Step      string         `json:"step,omitempty"`
	Text      string         `json:"-"`
	For       string         `json:"for,omitempty"`
	Reason    string         `json:"reason,omitempty"`
}

const restartReason = "then restart the MCP server in your client (reload it, or /mcp in Claude Code)"

var profileCommands = [][]string{{"auth", "login"}}

func keepsProfile(args []string) bool {
	for _, prefix := range profileCommands {
		if len(args) >= len(prefix) && slices.Equal(args[:len(prefix)], prefix) {
			return true
		}
	}
	return false
}

func UserCommand(name string, profile string, args ...string) string {
	words := append([]string{name}, args...)
	if profile != "" && keepsProfile(args) {
		words = append(words, "--profile", profile)
	}
	return strings.Join(words, " ")
}

type NextContext struct {
	Name    string
	Profile string
	Origin  string
}

func NextFor(code string, c NextContext, fromCLI []output.Next) []Next {
	switch code {
	case "credential_missing", "credential_invalid", "credential_expired", "credential_revoked", "unauthenticated":
		return []Next{{Command: UserCommand(c.Name, c.Profile, "auth", "login"), For: ForUser, Reason: "sign in from a terminal, then retry"}}
	case "incompatible_cli", "incompatible_server":
		return []Next{{Command: c.Name + " update", For: ForUser, Reason: restartReason}}
	case "panel_session_required":
		next := Next{For: ForUser, Reason: "only a person signed in to the dashboard can do this; the MCP server never can"}
		if c.Origin != "" {
			next.URL = c.Origin
		}
		return []Next{next}
	case "live_writes_disabled":
		return []Next{{Command: c.Name + " mcp --allow-live", For: ForUser, Reason: "start the server with live writes in your client config, " + restartReason}}
	}
	next := []Next{}
	for _, item := range fromCLI {
		command, words := item.Command, strings.Fields(item.Command)
		isCredential := strings.HasPrefix(command, c.Name+" ") && keepsProfile(words[1:])
		if index := slices.Index(words, "--profile"); !isCredential && index >= 0 && index+1 < len(words) {
			command = strings.Join(slices.Delete(words, index, index+2), " ")
		}
		step := item.Step
		if item.URL != "" || command != "" {
			step = ""
		}
		next = append(next, Next{Command: command, URL: item.URL, Step: step, Text: item.Step, For: ForUser, Reason: item.Reason})
	}
	return next
}
