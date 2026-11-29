package app

import (
	"bytes"
	"strings"
	"testing"

	"github.com/marquekey/marquekey/apps/cli/internal/output"
)

func newTestApp(stdinTTY bool, stderrTTY bool, json bool, input string) (*App, *bytes.Buffer) {
	stderr := &bytes.Buffer{}
	a := &App{
		Name:      "marquekey",
		Prefix:    "MARQUEKEY_",
		Stdin:     strings.NewReader(input),
		Stdout:    &bytes.Buffer{},
		Stderr:    stderr,
		StdinFd:   -1,
		StdinTTY:  stdinTTY,
		StdoutTTY: !json,
		StderrTTY: stderrTTY,
		Getenv:    func(string) string { return "" },
		Out:       &output.Printer{Stdout: &bytes.Buffer{}, Stderr: stderr},
	}
	a.SetOutputKind(output.KindDocument)
	return a, stderr
}

func TestPromptsNeedStdinAndStderrInATerminal(t *testing.T) {
	cases := []struct {
		stdin, stderr, json bool
		canPrompt           bool
	}{
		{true, true, false, true},
		{false, true, false, false},
		{true, false, false, false},
		{true, true, true, false},
	}
	for _, c := range cases {
		a, _ := newTestApp(c.stdin, c.stderr, c.json, "y\n")
		if a.CanPrompt() != c.canPrompt {
			t.Errorf("stdin=%v stderr=%v json=%v: CanPrompt = %v", c.stdin, c.stderr, c.json, a.CanPrompt())
		}
	}
}

func TestWithoutATerminalAQuestionIsConfirmationRequired(t *testing.T) {
	a, stderr := newTestApp(false, true, false, "y\n")
	next := output.Next{Command: "marquekey apply --yes"}
	_, err := a.Confirm("Apply?", false, next)
	typed, ok := output.As[*output.Error](err)
	if !ok || typed.Code != "confirmation_required" || typed.Next[0].Command != "marquekey apply --yes" {
		t.Fatalf("err = %#v", err)
	}
	if stderr.Len() != 0 {
		t.Fatalf("asked anyway: %q", stderr.String())
	}
}

func TestJSONModeNeverAsks(t *testing.T) {
	a, _ := newTestApp(true, true, true, "y\n")
	if _, err := a.Confirm("Apply?", true); err == nil {
		t.Fatal("asked in JSON mode")
	}
}

func TestConfirmReadsTheAnswerWithItsDefault(t *testing.T) {
	a, stderr := newTestApp(true, true, false, "\nyes\nno\n")
	for _, want := range []bool{true, true, false} {
		got, err := a.Confirm("Replace it?", true)
		if err != nil || got != want {
			t.Fatalf("got %v %v, want %v", got, err, want)
		}
	}
	if !strings.Contains(stderr.String(), "Replace it? [Y/n]") {
		t.Fatalf("question = %q", stderr.String())
	}
}

func TestColorFollowsTheTerminalAndNoColor(t *testing.T) {
	a, _ := newTestApp(true, true, false, "")
	if !a.Out.Color {
		t.Fatal("no color in a terminal")
	}
	a.Getenv = func(name string) string {
		if name == "NO_COLOR" {
			return "1"
		}
		return ""
	}
	a.SetOutputKind(output.KindDocument)
	if a.Out.Color || a.Out.ErrorColor {
		t.Fatal("color with NO_COLOR")
	}
}

func TestTextCommandsStayTextInAPipe(t *testing.T) {
	a, _ := newTestApp(false, false, true, "")
	a.SetOutputKind(output.KindText)
	if a.Out.JSON {
		t.Fatal("a text command switched to JSON in a pipe")
	}
	a.Flags.JSON, a.Flags.JSONSet = true, true
	a.SetOutputKind(output.KindText)
	if !a.Out.JSON {
		t.Fatal("--json was ignored")
	}
}
