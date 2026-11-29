package app

import (
	"bufio"
	"io"
	"os"
	"strings"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/output"

	"golang.org/x/term"
)

type Globals struct {
	JSON    bool
	JSONSet bool
	Profile string
	Product string
	Mode    string
	Debug   bool
}

type App struct {
	Name        string
	Prefix      string
	Version     string
	Stdin       io.Reader
	Stdout      io.Writer
	Stderr      io.Writer
	StdinFd     int
	StdinTTY    bool
	StdoutTTY   bool
	StderrTTY   bool
	Getenv      func(string) string
	Now         func() time.Time
	Dir         string
	UserAgent   string
	Flags       Globals
	CommandPath []string
	Out         *output.Printer
	lines       *bufio.Reader
}

func (a *App) Env(suffix string) string {
	return a.Getenv(a.Prefix + suffix)
}

func (a *App) SetOutputKind(kind string) {
	a.Out.Kind = kind
	if a.Flags.JSONSet {
		a.Out.JSON = a.Flags.JSON
	} else {
		a.Out.JSON = kind != output.KindText && !a.StdoutTTY
	}
	hasColor := !a.Out.JSON && a.Getenv("NO_COLOR") == ""
	a.Out.Color = hasColor && a.StdoutTTY
	a.Out.ErrorColor = hasColor && a.StderrTTY
}

func (a *App) CanPrompt() bool {
	return a.StdinTTY && a.StderrTTY && !a.Out.JSON
}

func (a *App) reader() *bufio.Reader {
	if a.lines == nil {
		a.lines = bufio.NewReader(a.Stdin)
	}
	return a.lines
}

func (a *App) ReadLine() (string, error) {
	line, err := a.reader().ReadString('\n')
	if err != nil && line == "" {
		return "", err
	}
	return strings.TrimRight(line, "\r\n"), nil
}

func (a *App) Ask(question string, next ...output.Next) (string, error) {
	if !a.CanPrompt() {
		return "", ConfirmationRequired(question, next...)
	}
	_, _ = io.WriteString(a.Stderr, question+" ")
	answer, err := a.ReadLine()
	if err != nil {
		return "", ConfirmationRequired(question, next...)
	}
	return strings.TrimSpace(answer), nil
}

func (a *App) Confirm(question string, defaultYes bool, next ...output.Next) (bool, error) {
	suffix := "[y/N]"
	if defaultYes {
		suffix = "[Y/n]"
	}
	answer, err := a.Ask(question+" "+suffix, next...)
	if err != nil {
		return false, err
	}
	switch strings.ToLower(answer) {
	case "":
		return defaultYes, nil
	case "y", "yes":
		return true, nil
	}
	return false, nil
}

func (a *App) AskSecret(question string, next ...output.Next) (string, error) {
	if !a.CanPrompt() {
		return "", ConfirmationRequired(question, next...)
	}
	_, _ = io.WriteString(a.Stderr, question+" ")
	if a.StdinFd < 0 {
		return a.ReadLine()
	}
	secret, err := term.ReadPassword(a.StdinFd)
	_, _ = io.WriteString(a.Stderr, "\n")
	if err != nil {
		return "", output.Internal(err)
	}
	return strings.TrimSpace(string(secret)), nil
}

func ConfirmationRequired(question string, next ...output.Next) *output.Error {
	return &output.Error{
		Code:    "confirmation_required",
		Message: "this needs an answer and there is no terminal to ask: " + strings.TrimSuffix(question, ":"),
		Next:    next,
	}
}

func (a *App) NextContext() output.NextContext {
	return output.NextContext{Name: a.Name, Prefix: a.Prefix, ContextFlags: a.ContextFlags()}
}

func (a *App) ContextFlags() []string {
	flags := []string{}
	if a.Flags.Profile != "" {
		flags = append(flags, "--profile", a.Flags.Profile)
	}
	if a.Flags.Product != "" {
		flags = append(flags, "--product", a.Flags.Product)
	}
	if a.Flags.Mode != "" {
		flags = append(flags, "--mode", a.Flags.Mode)
	}
	return flags
}

func IsTerminal(file *os.File) bool {
	return term.IsTerminal(int(file.Fd()))
}
