package mcp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/auth"
	"github.com/marquekey/marquekey/apps/cli/internal/contexts"
	"github.com/marquekey/marquekey/apps/cli/internal/output"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/spf13/cobra"
)

const maxClientField = 64

type stamp struct {
	path    string
	size    int64
	modTime time.Time
}

func stampOf(path string) stamp {
	info, err := os.Stat(path)
	if err != nil {
		return stamp{path: path}
	}
	return stamp{path: path, size: info.Size(), modTime: info.ModTime()}
}

type Server struct {
	App        *app.App
	Dir        string
	Executable string
	AllowLive  bool
	Now        func() time.Time
	started    stamp
	sdk        *sdk.Server
	mu         sync.Mutex
	warnedDay  string
	pending    map[string]*Pending
	tools      []*sdk.Tool
	operations *Index
}

type Options struct {
	Dir        string
	Executable string
	AllowLive  bool
}

type Tool struct {
	Spec Spec
	Run  ToolFunc
}

func Tools() []Tool {
	return []Tool{
		{getContextSpec, getContext},
		{searchSpec, searchOperations},
		{describeSpec, describeOperation},
		{readSpec, readOperation},
		{callSpec, callOperation},
		{listProductsSpec, listProducts},
		{getCatalogSpec, getCatalog},
		{searchCustomersSpec, searchCustomers},
		{getCustomerSpec, getCustomer},
		{searchLicensesSpec, searchLicenses},
		{getLicenseSpec, getLicense},
		{listActivationsSpec, listActivations},
		{getUsageSpec, getUsage},
		{listEventsSpec, listEvents},
		{explainSpec, explainActivationFailure},
		{createLicenseSpec, createLicense},
		{suspendLicenseSpec, suspendLicense},
		{resumeLicenseSpec, resumeLicense},
		{rotateLicenseKeySpec, rotateLicenseKey},
		{deactivateActivationSpec, deactivateActivation},
		{listPaymentLinksSpec, listPaymentLinks},
		{createPaymentLinkSpec, createPaymentLink},
		{cancelPaymentLinkSpec, cancelPaymentLink},
		{searchOrdersSpec, searchOrders},
		{getOrderSpec, getOrder},
		{getSubscriptionSpec, getSubscription},
		{explainPaymentSpec, explainPayment},
		{explainWebhookSpec, explainWebhookDelivery},
		{extendTrialSpec, extendTrial},
		{moveTrialToSalesSpec, moveTrialToSales},
		{getReportSpec, getReport},
		{listArtifactsSpec, listArtifacts},
		{publishArtifactSpec, publishArtifact},
		{yankArtifactSpec, yankArtifact},
	}
}

func Command(a *app.App) *cobra.Command {
	options := Options{}
	command := &cobra.Command{
		Use:         "mcp",
		Short:       "Start the MCP server on stdio for AI agents, with the credential and context of the CLI",
		Args:        cobra.NoArgs,
		Annotations: map[string]string{"output": output.KindText},
		RunE: func(cmd *cobra.Command, _ []string) error {
			options.Executable, _ = os.Executable()
			server, err := NewServer(a, options)
			if err != nil {
				return err
			}
			transport := &sdk.IOTransport{Reader: io.NopCloser(a.Stdin), Writer: nopCloser{a.Stdout}}
			err = server.sdk.Run(cmd.Context(), transport)
			if cmd.Context().Err() != nil {
				return cmd.Context().Err()
			}
			if err != nil && !errors.Is(err, io.EOF) {
				return output.Internal(err)
			}
			return nil
		},
	}
	command.Flags().StringVar(&options.Dir, "dir", "", "folder whose .marquekey/context.json gives the product and mode; the default is the folder the client starts the server in")
	command.Flags().BoolVar(&options.AllowLive, "allow-live", false, "allow writes in live mode; each one needs a person to accept it in the form of the client")
	command.AddCommand(installCommand(a))
	return command
}

type nopCloser struct{ io.Writer }

func (nopCloser) Close() error { return nil }

func NewServer(a *app.App, options Options) (*Server, error) {
	dir := options.Dir
	if dir == "" {
		wd, err := os.Getwd()
		if err != nil {
			return nil, output.Internal(err)
		}
		dir = wd
	}
	absolute, err := filepath.Abs(dir)
	if err != nil {
		return nil, output.Internal(err)
	}
	s := &Server{App: a, Dir: absolute, Executable: options.Executable, AllowLive: options.AllowLive, Now: a.Now, started: stampOf(options.Executable), pending: map[string]*Pending{}}
	s.sdk = sdk.NewServer(&sdk.Implementation{Name: a.Name, Version: a.Version}, &sdk.ServerOptions{
		Capabilities: &sdk.ServerCapabilities{Tools: &sdk.ToolCapabilities{}},
		Instructions: untrustedInstructions,
		Logger:       slog.New(slog.NewTextHandler(a.Stderr, &slog.HandlerOptions{Level: slog.LevelWarn})),
	})
	for _, tool := range Tools() {
		s.Add(tool.Spec, tool.Run)
	}
	return s, nil
}

func (s *Server) SDK() *sdk.Server {
	return s.sdk
}

func (s *Server) binaryReplaced() bool {
	if s.Executable == "" {
		return false
	}
	return stampOf(s.Executable) != s.started
}

func cleanClientField(value string) string {
	cleaned := strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.IsSpace(r) {
			return -1
		}
		return r
	}, value)
	if cleaned == "" {
		return "unknown"
	}
	return Clip(cleaned, maxClientField)
}

func UserAgent(name string, version string, client *sdk.Implementation) string {
	clientName, clientVersion := "", ""
	if client != nil {
		clientName, clientVersion = client.Name, client.Version
	}
	return fmt.Sprintf("%s/%s (%s/%s) mcp/%s/%s", name, version, runtime.GOOS, runtime.GOARCH, cleanClientField(clientName), cleanClientField(clientVersion))
}

type Call struct {
	Server   *Server
	Request  *sdk.CallToolRequest
	Args     *Args
	App      *app.App
	Context  *output.Context
	Warnings []Warning
	conn     *auth.Connection
	conns    []*auth.Connection
	mode     string
}

func (c *Call) close() {
	for _, conn := range c.conns {
		conn.Client.CloseIdleConnections()
	}
	c.conns = nil
}

func (s *Server) newCall(req *sdk.CallToolRequest, known []string) *Call {
	a := *s.App
	a.Out = &output.Printer{Stdout: io.Discard, Stderr: io.Discard, JSON: true, Kind: output.KindDocument}
	a.Stdin = strings.NewReader("")
	a.StdinFd = -1
	a.StdinTTY, a.StdoutTTY, a.StderrTTY = false, false, false
	a.Dir = s.Dir
	a.UserAgent = UserAgent(a.Name, a.Version, req.ClientInfo())
	args := &Args{values: map[string]json.RawMessage{}}
	if raw := req.Params.Arguments; len(raw) > 0 && string(raw) != "null" && json.Unmarshal(raw, &args.values) != nil {
		args.issues = append(args.issues, Issue{Path: "", Message: "the arguments must be a JSON object"})
	}
	unknown := []string{}
	for name := range args.values {
		if !slices.Contains(known, name) {
			unknown = append(unknown, name)
		}
	}
	sort.Strings(unknown)
	for _, name := range unknown {
		args.issues = append(args.issues, Issue{Path: name, Message: "unknown argument; the tool takes " + listOrNone(known)})
	}
	return &Call{Server: s, Request: req, Args: args, App: &a}
}

func (c *Call) Warn(code string, message string) {
	c.Warnings = append(c.Warnings, Warning{Code: code, Message: message})
}

func (c *Call) Profile() string {
	if c.conn != nil {
		return c.conn.Target.Profile
	}
	if c.App.Flags.Profile != "" {
		return c.App.Flags.Profile
	}
	return c.App.Env("PROFILE")
}

func (c *Call) NextContext() NextContext {
	next := NextContext{Name: c.App.Name, Profile: c.Profile()}
	if c.conn != nil {
		next.Origin = c.conn.Target.Origin
	}
	return next
}

func (c *Call) Connect(ctx context.Context) (*auth.Connection, error) {
	if c.Server.binaryReplaced() {
		return nil, Fail("server_restart_required", "the CLI was updated; restart the MCP server in your client")
	}
	conn, _, err := contexts.Connect(ctx, c.App)
	c.collectWarnings()
	if err != nil {
		return nil, err
	}
	c.conns = append(c.conns, conn)
	c.conn, c.mode = conn, ""
	c.Context = c.App.Out.Context
	return conn, nil
}

func (c *Call) Mode(ctx context.Context, conn *auth.Connection) (string, error) {
	if c.mode != "" {
		return c.mode, nil
	}
	mode, err := conn.Mode(ctx)
	if err != nil {
		return "", err
	}
	c.mode = mode
	if c.Context != nil && c.Context.Mode == "" {
		described := *c.Context
		described.Mode = c.mode
		c.Context = &described
	}
	return c.mode, nil
}

func (c *Call) collectWarnings() {
	day := c.Server.Now().UTC().Format("2006-01-02")
	for _, warning := range c.App.Out.Warnings {
		if warning.Code == "credential_expiring" {
			c.Server.mu.Lock()
			isRepeated := c.Server.warnedDay == day
			c.Server.warnedDay = day
			c.Server.mu.Unlock()
			if isRepeated {
				continue
			}
		}
		c.Warn(warning.Code, warning.Message)
	}
	c.App.Out.Warnings = nil
}

type ToolFunc func(ctx context.Context, c *Call) (any, error)

type Spec struct {
	Name        string
	Title       string
	Description string
	Input       map[string]any
	Required    []string
	Result      []string
	ReadOnly    bool
	Destructive bool
	Idempotent  bool
	MaxBytes    int
}

func (spec Spec) tool() *sdk.Tool {
	properties := spec.Input
	if properties == nil {
		properties = map[string]any{}
	}
	input := map[string]any{"type": "object", "properties": properties, "additionalProperties": false}
	if len(spec.Required) > 0 {
		input["required"] = spec.Required
	}
	result := map[string]any{}
	for _, key := range spec.Result {
		result[key] = map[string]any{}
	}
	outputSchema := map[string]any{
		"type": "object",
		"properties": map[string]any{
			"ok":       map[string]any{"type": "boolean"},
			"context":  map[string]any{"type": "object"},
			"result":   map[string]any{"type": "object", "properties": result},
			"warnings": map[string]any{"type": "array", "items": map[string]any{"type": "object"}},
			"error":    map[string]any{"type": "object"},
		},
		"required": []string{"ok", "warnings"},
	}
	closedWorld := false
	destructive := spec.Destructive
	return &sdk.Tool{
		Name:         spec.Name,
		Title:        spec.Title,
		Description:  spec.Description,
		InputSchema:  input,
		OutputSchema: outputSchema,
		Annotations: &sdk.ToolAnnotations{
			ReadOnlyHint:    spec.ReadOnly,
			DestructiveHint: &destructive,
			IdempotentHint:  spec.Idempotent,
			OpenWorldHint:   &closedWorld,
		},
	}
}

type Catalog struct {
	Tools []*sdk.Tool `json:"tools"`
	Codes []CodeInfo  `json:"codes"`
}

func (s *Server) Catalog() Catalog {
	catalog := Catalog{Tools: slices.Clone(s.tools), Codes: Codes()}
	slices.SortFunc(catalog.Tools, func(a, b *sdk.Tool) int { return strings.Compare(a.Name, b.Name) })
	return catalog
}

func (s *Server) Add(spec Spec, run ToolFunc) {
	s.tools = append(s.tools, spec.tool())
	known := []string{}
	for name := range spec.Input {
		known = append(known, name)
	}
	max := spec.MaxBytes
	if max == 0 {
		max = MaxResponseBytes
	}
	s.sdk.AddTool(spec.tool(), func(ctx context.Context, req *sdk.CallToolRequest) (*sdk.CallToolResult, error) {
		call := s.newCall(req, known)
		result, err := run(ctx, call)
		call.close()
		if raw, ok := result.(*sdk.CallToolResult); ok && err == nil {
			return raw, nil
		}
		if err == nil {
			result = MarkUntrusted(result)
		}
		envelope := &Envelope{OK: err == nil, Context: call.Context, Result: result, Warnings: call.Warnings}
		if envelope.Warnings == nil {
			envelope.Warnings = []Warning{}
		}
		if err != nil {
			envelope.Result, envelope.Error = nil, ToError(err, call.NextContext())
		}
		data := Fit(envelope, max)
		var structured map[string]any
		_ = json.Unmarshal(data, &structured)
		content := []sdk.Content{&sdk.TextContent{Text: string(data)}}
		if envelope.Error != nil {
			for _, next := range envelope.Error.Next {
				if next.Text != "" {
					content = append(content, &sdk.TextContent{Text: "Next step: " + next.Text})
				}
			}
		}
		return &sdk.CallToolResult{
			StructuredContent: structured,
			Content:           content,
			IsError:           !envelope.OK,
		}, nil
	})
}

func StringArg(description string) map[string]any {
	return map[string]any{"type": "string", "description": description}
}

func IntegerArg(description string) map[string]any {
	return map[string]any{"type": "integer", "description": description}
}

func BooleanArg(description string) map[string]any {
	return map[string]any{"type": "boolean", "description": description}
}

func EnumArg(description string, values ...string) map[string]any {
	return map[string]any{"type": "string", "description": description, "enum": values}
}

func ListArg(description string) map[string]any {
	return map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "description": description}
}

func ObjectArg(description string) map[string]any {
	return map[string]any{"type": "object", "description": description}
}
