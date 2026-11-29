package output

import (
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"unicode"
)

const (
	KindDocument = "document"
	KindNDJSON   = "ndjson"
	KindText     = "text"
	KindRaw      = "raw"
)

type Context struct {
	Instance      string `json:"instance,omitempty"`
	Profile       string `json:"profile,omitempty"`
	ProfileSource string `json:"profileSource,omitempty"`
	Product       string `json:"product,omitempty"`
	Mode          string `json:"mode,omitempty"`
	Source        string `json:"source,omitempty"`
}

type Warning struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type Document struct {
	OK       bool      `json:"ok"`
	ExitCode int       `json:"exitCode,omitempty"`
	Context  *Context  `json:"context,omitempty"`
	Result   any       `json:"result,omitempty"`
	Error    *Error    `json:"error,omitempty"`
	Warnings []Warning `json:"warnings"`
}

type finalLine struct {
	Type     string    `json:"type"`
	OK       bool      `json:"ok"`
	ExitCode int       `json:"exitCode"`
	Context  *Context  `json:"context,omitempty"`
	Result   any       `json:"result,omitempty"`
	Error    *Error    `json:"error,omitempty"`
	Warnings []Warning `json:"warnings"`
}

type Printer struct {
	Stdout      io.Writer
	Stderr      io.Writer
	JSON        bool
	Color       bool
	ErrorColor  bool
	Kind        string
	Context     *Context
	Warnings    []Warning
	hasEvents   bool
	hasFinished bool
}

func (p *Printer) Warn(code string, message string) {
	for _, existing := range p.Warnings {
		if existing.Code == code && existing.Message == message {
			return
		}
	}
	p.Warnings = append(p.Warnings, Warning{Code: code, Message: message})
	if !p.JSON {
		fmt.Fprintf(p.Stderr, "%s %s\n", paint(p.ErrorColor, Yellow, "warning:"), message)
	}
}

func Printable(text string) string {
	return strings.Map(func(r rune) rune {
		if r != '\t' && unicode.IsControl(r) {
			return '\uFFFD'
		}
		return r
	}, text)
}

func printableLines(text string) string {
	return strings.Map(func(r rune) rune {
		if r != '\t' && r != '\n' && unicode.IsControl(r) {
			return '\uFFFD'
		}
		return r
	}, text)
}

func printableArgs(args []any) []any {
	clean := make([]any, len(args))
	for i, arg := range args {
		if text, ok := arg.(string); ok {
			clean[i] = printableLines(text)
			continue
		}
		clean[i] = arg
	}
	return clean
}

func (p *Printer) Notice(format string, args ...any) {
	if p.JSON {
		return
	}
	fmt.Fprintf(p.Stderr, format+"\n", printableArgs(args)...)
}

func (p *Printer) Human(format string, args ...any) {
	if p.JSON {
		return
	}
	fmt.Fprintf(p.Stdout, format+"\n", printableArgs(args)...)
}

func (p *Printer) warnings() []Warning {
	if p.Warnings == nil {
		return []Warning{}
	}
	return p.Warnings
}

func (p *Printer) writeJSON(value any) {
	encoder := json.NewEncoder(p.Stdout)
	encoder.SetEscapeHTML(false)
	_ = encoder.Encode(value)
}

func (p *Printer) Event(value any) {
	if !p.JSON {
		return
	}
	p.hasEvents = true
	p.writeJSON(value)
}

func (p *Printer) IsStreaming() bool {
	return p.JSON && (p.Kind == KindNDJSON || p.hasEvents)
}

func (p *Printer) Result(result any) {
	if !p.JSON || p.hasFinished {
		return
	}
	p.hasFinished = true
	if p.IsStreaming() {
		p.writeJSON(finalLine{Type: "result", OK: true, Context: p.Context, Result: result, Warnings: p.warnings()})
		return
	}
	p.writeJSON(Document{OK: true, Context: p.Context, Result: result, Warnings: p.warnings()})
}

func (p *Printer) Fail(err *Error) int {
	exit := err.ExitCode()
	if p.hasFinished {
		return exit
	}
	p.hasFinished = true
	if err.Issues == nil {
		err.Issues = []any{}
	}
	if err.Suggestions == nil {
		err.Suggestions = []string{}
	}
	if err.Next == nil {
		err.Next = []Next{}
	}
	if p.JSON && p.IsStreaming() {
		p.writeJSON(finalLine{Type: "result", OK: false, ExitCode: exit, Context: p.Context, Error: err, Warnings: p.warnings()})
		return exit
	}
	if p.JSON && p.Kind == KindRaw {
		return p.WriteErrorDocument(p.Stderr, err)
	}
	if p.JSON {
		p.writeJSON(Document{OK: false, ExitCode: exit, Context: p.Context, Error: err, Warnings: p.warnings()})
		return exit
	}
	p.writeHumanError(p.Stderr, err)
	return exit
}

func (p *Printer) WriteErrorDocument(w io.Writer, err *Error) int {
	exit := err.ExitCode()
	documented := *err
	documented.Docs = err.DocsURL()
	err = &documented
	encoder := json.NewEncoder(w)
	encoder.SetEscapeHTML(false)
	_ = encoder.Encode(Document{OK: false, ExitCode: exit, Context: p.Context, Error: err, Warnings: p.warnings()})
	return exit
}

func (p *Printer) writeHumanError(w io.Writer, original *Error) {
	err := *original
	err.Message = printableLines(err.Message)
	err.Suggestions = cleanAll(err.Suggestions)
	err.Candidates = cleanAll(err.Candidates)
	err.Docs = Printable(original.DocsURL())
	err.Next = append([]Next(nil), err.Next...)
	for i := range err.Next {
		err.Next[i].Command = Printable(err.Next[i].Command)
		err.Next[i].Step = Printable(err.Next[i].Step)
		err.Next[i].Reason = Printable(err.Next[i].Reason)
	}
	fmt.Fprintf(w, "%s %s\n", paint(p.ErrorColor, Red, "error:"), err.Message)
	if len(err.Suggestions) > 0 {
		fmt.Fprintf(w, "did you mean: %s\n", strings.Join(err.Suggestions, ", "))
	}
	if len(err.Candidates) > 0 {
		fmt.Fprintf(w, "choose one of: %s\n", strings.Join(err.Candidates, ", "))
	}
	for _, next := range err.Next {
		if next.Command == "" && next.Step != "" {
			fmt.Fprintf(w, "Next: %s\n", next.Step)
			continue
		}
		if next.Reason == "" {
			fmt.Fprintf(w, "  %s\n", next.Command)
			continue
		}
		fmt.Fprintf(w, "  %s  (%s)\n", next.Command, next.Reason)
	}
	if err.Docs != "" {
		fmt.Fprintf(w, "docs: %s\n", err.Docs)
	}
}

const (
	Red    = "31"
	Green  = "32"
	Yellow = "33"
	Bold   = "1"
	Dim    = "2"
	Cyan   = "36"
)

func cleanAll(items []string) []string {
	clean := make([]string, len(items))
	for i, item := range items {
		clean[i] = Printable(item)
	}
	return clean
}

func paint(enabled bool, code string, text string) string {
	if !enabled {
		return text
	}
	return "\x1b[" + code + "m" + text + "\x1b[0m"
}

func (p *Printer) Paint(code string, text string) string {
	return paint(p.Color, code, text)
}
