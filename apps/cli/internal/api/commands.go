package api

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"

	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/output"

	"github.com/spf13/cobra"
)

//go:embed openapi.json
var openAPIDocument []byte

type Caller interface {
	Call(ctx context.Context, request Request, out any) error
	Stream(ctx context.Context, path string, query url.Values, lastID string, onEvent func(Event) error) (string, error)
}

type Schema struct {
	Ref        string             `json:"$ref"`
	Type       any                `json:"type"`
	Format     string             `json:"format"`
	Enum       []any              `json:"enum"`
	Items      *Schema            `json:"items"`
	Properties map[string]*Schema `json:"properties"`
	Required   []string           `json:"required"`
	AllOf      []*Schema          `json:"allOf"`
	AnyOf      []*Schema          `json:"anyOf"`
	Desc       string             `json:"description"`
	ID         bool               `json:"x-id"`
}

type Parameter struct {
	Name        string  `json:"name"`
	In          string  `json:"in"`
	Required    bool    `json:"required"`
	Description string  `json:"description"`
	Schema      *Schema `json:"schema"`
	Completion  any     `json:"x-completion"`
}

type CompletionSource struct {
	Resource    string         `json:"resource"`
	Value       string         `json:"value"`
	Label       string         `json:"label"`
	Description string         `json:"description"`
	Params      map[string]any `json:"params"`
}

type Operation struct {
	OperationID      string            `json:"operationId"`
	Summary          string            `json:"summary"`
	Description      string            `json:"description"`
	Parameters       []Parameter       `json:"parameters"`
	Secrets          []string          `json:"x-secrets"`
	ReadOnly         bool              `json:"x-read-only"`
	AuthPolicy       string            `json:"x-auth-policy"`
	Writes           string            `json:"x-writes"`
	Tags             []string          `json:"tags"`
	CompletionSource *CompletionSource `json:"x-completion-source"`
	RequestBody      *struct {
		Content map[string]struct {
			Schema *Schema `json:"schema"`
		} `json:"content"`
	} `json:"requestBody"`
	Responses map[string]struct {
		Content map[string]struct {
			Schema *Schema `json:"schema"`
		} `json:"content"`
	} `json:"responses"`
	Method string `json:"-"`
	Path   string `json:"-"`
}

type Document struct {
	Paths      map[string]map[string]*Operation `json:"paths"`
	Components struct {
		Schemas map[string]*Schema `json:"schemas"`
	} `json:"components"`
	sources map[string]*Operation
}

func LoadDocument() (*Document, error) {
	document := &Document{}
	if err := json.Unmarshal(openAPIDocument, document); err != nil {
		return nil, err
	}
	for path, item := range document.Paths {
		for method, operation := range item {
			operation.Method = strings.ToUpper(method)
			operation.Path = path
		}
	}
	return document, nil
}

var writesLive = sync.OnceValues(func() (map[string]bool, error) {
	document, err := LoadDocument()
	if err != nil {
		return nil, err
	}
	scopes := map[string]bool{}
	for _, operation := range document.Operations() {
		scopes[operation.OperationID] = operation.Writes == "live"
	}
	return scopes, nil
})

func WritesLive(operationID string) (bool, error) {
	scopes, err := writesLive()
	if err != nil {
		return false, output.Internal(err)
	}
	live, ok := scopes[operationID]
	if !ok {
		return false, output.Internal(fmt.Errorf("%s is not an operation of the OpenAPI document", operationID))
	}
	return live, nil
}

func (d *Document) Operations() []*Operation {
	list := []*Operation{}
	for _, item := range d.Paths {
		for _, operation := range item {
			list = append(list, operation)
		}
	}
	sort.Slice(list, func(i, j int) bool { return list[i].OperationID < list[j].OperationID })
	return list
}

func (d *Document) Resolve(schema *Schema) *Schema {
	for schema != nil && schema.Ref != "" {
		schema = d.Components.Schemas[strings.TrimPrefix(schema.Ref, "#/components/schemas/")]
	}
	if schema == nil {
		return &Schema{}
	}
	if len(schema.AllOf) == 0 {
		return schema
	}
	merged := &Schema{Type: "object", Properties: map[string]*Schema{}}
	for _, part := range schema.AllOf {
		for name, property := range d.Resolve(part).Properties {
			merged.Properties[name] = property
		}
	}
	return merged
}

var upper = regexp.MustCompile(`([a-z0-9])([A-Z])`)

func Kebab(text string) string {
	return strings.ToLower(upper.ReplaceAllString(text, "$1-$2"))
}

var DashboardPolicies = []string{"requireCookieSession", "requireWebSession", "requireOperator", "requireOperatorOrToken"}

var sessionPolicies = []string{"requireSession", "requirePendingSession"}

func (o *Operation) NeedsSession() bool {
	return slices.Contains(sessionPolicies, o.AuthPolicy)
}

func (o *Operation) DashboardOnly() bool {
	return slices.Contains(DashboardPolicies, o.AuthPolicy)
}

func (o *Operation) PathParameters() []Parameter {
	list := []Parameter{}
	for _, parameter := range o.Parameters {
		if parameter.In == "path" {
			list = append(list, parameter)
		}
	}
	sort.SliceStable(list, func(i, j int) bool {
		return strings.Index(o.Path, "{"+list[i].Name+"}") < strings.Index(o.Path, "{"+list[j].Name+"}")
	})
	return list
}

func (o *Operation) Has(in string, name string) bool {
	return slices.ContainsFunc(o.Parameters, func(parameter Parameter) bool { return parameter.In == in && parameter.Name == name })
}

func (o *Operation) isStream() bool {
	_, ok := o.Responses["200"].Content["text/event-stream"]
	return ok
}

func (o *Operation) writes() bool {
	return o.Method != http.MethodGet && o.Method != http.MethodHead && !o.ReadOnly
}

func (o *Operation) BodyType() (string, *Schema) {
	if o.RequestBody == nil {
		return "", nil
	}
	for _, kind := range []string{"application/json", "multipart/form-data", "application/zip", "application/octet-stream"} {
		if content, ok := o.RequestBody.Content[kind]; ok {
			return kind, content.Schema
		}
	}
	return "", nil
}

var reservedFlags = map[string]bool{"json": true, "profile": true, "product": true, "mode": true, "debug": true, "body": true, "all": true, "help": true, "yes": true}

type ConfirmFunc func(ctx context.Context, caller Caller, action string, writesLive bool) error

type flagBinding struct {
	name   string
	in     string
	schema *Schema
	value  *string
	values *[]string
}

func schemaType(schema *Schema) string {
	for _, variant := range schema.AnyOf {
		if schemaType(variant) == "array" {
			return "array"
		}
	}
	if text, ok := schema.Type.(string); ok {
		return text
	}
	if list, ok := schema.Type.([]any); ok {
		for _, item := range list {
			if text, ok := item.(string); ok && text != "null" {
				return text
			}
		}
	}
	return ""
}

func isScalar(schema *Schema) bool {
	return slices.Contains([]string{"string", "integer", "number", "boolean"}, schemaType(schema))
}

func describe(schema *Schema, text string) string {
	if len(schema.Enum) > 0 {
		values := []string{}
		for _, value := range schema.Enum {
			values = append(values, fmt.Sprint(value))
		}
		return strings.TrimSpace(text + " (" + strings.Join(values, ", ") + ")")
	}
	return text
}

func convert(binding flagBinding) (any, error) {
	raw := *binding.value
	if len(binding.schema.Enum) > 0 && !slices.ContainsFunc(binding.schema.Enum, func(value any) bool { return fmt.Sprint(value) == raw }) {
		return nil, &output.Error{Code: "invalid_flag", Message: fmt.Sprintf("--%s must be one of %s", Kebab(binding.name), describe(binding.schema, "")), Exit: 2}
	}
	switch schemaType(binding.schema) {
	case "integer":
		number, err := strconv.ParseInt(raw, 10, 64)
		if err != nil {
			return nil, &output.Error{Code: "invalid_flag", Message: "--" + Kebab(binding.name) + " must be an integer", Exit: 2}
		}
		return number, nil
	case "number":
		number, err := strconv.ParseFloat(raw, 64)
		if err != nil {
			return nil, &output.Error{Code: "invalid_flag", Message: "--" + Kebab(binding.name) + " must be a number", Exit: 2}
		}
		return number, nil
	case "boolean":
		value, err := strconv.ParseBool(raw)
		if err != nil {
			return nil, &output.Error{Code: "invalid_flag", Message: "--" + Kebab(binding.name) + " must be true or false", Exit: 2}
		}
		return value, nil
	}
	return raw, nil
}

func readBody(a *app.App, value string) ([]byte, error) {
	switch {
	case value == "-":
		return io.ReadAll(a.Stdin)
	case strings.HasPrefix(value, "@"):
		return os.ReadFile(value[1:])
	}
	return []byte(value), nil
}

type generated struct {
	app       *app.App
	document  *Document
	operation *Operation
	connect   func(context.Context) (Caller, error)
	confirm   ConfirmFunc
	bindings  []flagBinding
	body      string
	all       bool
	yes       bool
}

func (g *generated) jsonBody() (map[string]any, error) {
	body := map[string]any{}
	if g.body != "" {
		data, err := readBody(g.app, g.body)
		if err != nil {
			return nil, &output.Error{Code: "invalid_flag", Message: "cannot read --body: " + err.Error(), Exit: 2}
		}
		if err := json.Unmarshal(data, &body); err != nil {
			return nil, &output.Error{Code: "invalid_flag", Message: "--body is not a JSON object: " + err.Error(), Exit: 2}
		}
	}
	return body, nil
}

func (g *generated) request(args []string) (Request, error) {
	operation := g.operation
	path := operation.Path
	for index, parameter := range operation.PathParameters() {
		path = strings.Replace(path, "{"+parameter.Name+"}", url.PathEscape(args[index]), 1)
	}
	request := Request{Method: operation.Method, Path: path, Query: url.Values{}}
	kind, _ := operation.BodyType()
	body := map[string]any{}
	if kind == "application/json" {
		parsed, err := g.jsonBody()
		if err != nil {
			return request, err
		}
		body = parsed
	}
	for _, binding := range g.bindings {
		if binding.values != nil {
			for _, item := range *binding.values {
				request.Query.Add(binding.name, item)
			}
			continue
		}
		if *binding.value == "" {
			continue
		}
		value, err := convert(binding)
		if err != nil {
			return request, err
		}
		if binding.in == "query" {
			request.Query.Set(binding.name, fmt.Sprint(value))
			continue
		}
		body[binding.name] = value
	}
	switch kind {
	case "application/json":
		if g.body != "" || len(body) > 0 || operation.Method != http.MethodGet {
			request.Body = body
		}
	case "application/zip", "application/octet-stream":
		if g.body == "" {
			return request, &output.Error{Code: "invalid_flag", Message: "this operation needs --body @<file>", Exit: 2}
		}
		data, err := readBody(g.app, g.body)
		if err != nil {
			return request, &output.Error{Code: "invalid_flag", Message: "cannot read --body: " + err.Error(), Exit: 2}
		}
		request.RawBody = strings.NewReader(string(data))
		request.ContentType = kind
	}
	return request, nil
}

func (g *generated) run(ctx context.Context, args []string) error {
	request, err := g.request(args)
	if err != nil {
		return err
	}
	caller, err := g.connect(ctx)
	if err != nil {
		return err
	}
	if g.operation.isStream() {
		return g.stream(ctx, caller, request)
	}
	if g.operation.writes() && !g.yes && g.confirm != nil {
		if err := g.confirm(ctx, caller, g.operation.OperationID, g.operation.Writes == "live"); err != nil {
			return err
		}
	}
	var result any
	if err := caller.Call(ctx, request, &result); err != nil {
		return err
	}
	if g.all {
		result, err = g.allPages(ctx, caller, request, result)
		if err != nil {
			return err
		}
	}
	g.print(result)
	return nil
}

func (g *generated) allPages(ctx context.Context, caller Caller, request Request, first any) (any, error) {
	page, ok := first.(map[string]any)
	if !ok {
		return first, nil
	}
	cursorName := "cursor"
	if !g.operation.Has("query", "cursor") {
		cursorName = "before"
	}
	items, _ := page["data"].([]any)
	for count := 1; count < 1000; count++ {
		next, _ := page["nextCursor"].(string)
		if next == "" {
			break
		}
		request.Query.Set(cursorName, next)
		var more any
		if err := caller.Call(ctx, request, &more); err != nil {
			return nil, err
		}
		page, _ = more.(map[string]any)
		batch, _ := page["data"].([]any)
		items = append(items, batch...)
	}
	return map[string]any{"data": items, "nextCursor": nil}, nil
}

func (g *generated) stream(ctx context.Context, caller Caller, request Request) error {
	_, err := caller.Stream(ctx, request.Path, request.Query, "", func(event Event) error {
		if event.Name == OpenedEvent {
			return nil
		}
		var data any
		if json.Unmarshal([]byte(event.Data), &data) != nil {
			data = event.Data
		}
		if g.app.Out.JSON {
			g.app.Out.Event(map[string]any{"type": "event", "event": event.Name, "id": event.ID, "data": data})
			return nil
		}
		g.app.Out.Human(g.app.Out.Paint(output.Dim, "%s")+" %s", event.Name, event.Data)
		return nil
	})
	if err == io.EOF {
		g.app.Out.Result(nil)
		return nil
	}
	return err
}

func (g *generated) print(result any) {
	if g.app.Out.JSON {
		g.app.Out.Result(result)
		return
	}
	if result == nil {
		g.app.Out.Notice("done")
		return
	}
	encoded, _ := json.MarshalIndent(result, "", "  ")
	g.app.Out.Human("%s", string(encoded))
}

var Complete func(resource string, path string, source CompletionSource) cobra.CompletionFunc

func (d *Document) completionFor(value any) cobra.CompletionFunc {
	resource, _ := value.(string)
	if list, ok := value.([]any); ok && len(list) > 0 {
		resource, _ = list[0].(string)
	}
	if Complete == nil || resource == "" || resource == "none" {
		return nil
	}
	if d.sources == nil {
		d.sources = map[string]*Operation{}
		for _, operation := range d.Operations() {
			if operation.CompletionSource != nil {
				d.sources[operation.CompletionSource.Resource] = operation
			}
		}
	}
	source := d.sources[resource]
	if source == nil {
		return nil
	}
	return Complete(resource, source.Path, *source.CompletionSource)
}

func (d *Document) command(a *app.App, operation *Operation, connect func(context.Context) (Caller, error), confirm ConfirmFunc) *cobra.Command {
	_, name, _ := strings.Cut(operation.OperationID, ".")
	g := &generated{app: a, document: d, operation: operation, connect: connect, confirm: confirm}
	positional := []string{}
	for _, parameter := range operation.PathParameters() {
		positional = append(positional, "<"+parameter.Name+">")
	}
	long := operation.Summary
	if operation.Description != "" {
		long += "\n\n" + operation.Description
	}
	if operation.NeedsSession() {
		long += "\n\nNeeds browser sign-in (" + a.Name + " auth login --browser); an API key is not enough."
	}
	if operation.DashboardOnly() {
		long += "\n\nOnly a person signed in to the dashboard can do this: the API rejects the credentials of the CLI."
	}
	kind := output.KindDocument
	if operation.isStream() {
		kind = output.KindNDJSON
	}
	command := &cobra.Command{
		Use:         strings.TrimSpace(Kebab(name) + " " + strings.Join(positional, " ")),
		Short:       operation.Summary,
		Long:        long,
		Args:        cobra.ExactArgs(len(positional)),
		Annotations: map[string]string{"output": kind, "operationId": operation.OperationID, "session": strconv.FormatBool(operation.NeedsSession())},
		RunE: func(cmd *cobra.Command, args []string) error {
			return g.run(cmd.Context(), args)
		},
	}
	used := map[string]bool{}
	for _, parameter := range operation.Parameters {
		flag := Kebab(parameter.Name)
		if parameter.In != "query" || reservedFlags[flag] || used[flag] {
			continue
		}
		used[flag] = true
		schema := parameter.Schema
		if schema == nil {
			schema = &Schema{Type: "string"}
		}
		if schemaType(schema) == "array" {
			values := new([]string)
			command.Flags().StringArrayVar(values, flag, nil, describe(schema, parameter.Description)+" (repeatable)")
			g.bindings = append(g.bindings, flagBinding{name: parameter.Name, in: "query", schema: schema, values: values})
			continue
		}
		value := new(string)
		command.Flags().StringVar(value, flag, "", describe(schema, parameter.Description))
		g.bindings = append(g.bindings, flagBinding{name: parameter.Name, in: "query", schema: schema, value: value})
	}
	kindOfBody, bodySchema := operation.BodyType()
	if kindOfBody != "" {
		command.Flags().StringVar(&g.body, "body", "", "the request body: JSON, @file or - for stdin")
	}
	if kindOfBody == "application/json" {
		resolved := d.Resolve(bodySchema)
		names := []string{}
		for property := range resolved.Properties {
			names = append(names, property)
		}
		sort.Strings(names)
		for _, property := range names {
			schema := d.Resolve(resolved.Properties[property])
			flag := Kebab(property)
			if !isScalar(schema) || reservedFlags[flag] || used[flag] {
				continue
			}
			used[flag] = true
			value := new(string)
			command.Flags().StringVar(value, flag, "", describe(schema, schema.Desc))
			g.bindings = append(g.bindings, flagBinding{name: property, in: "body", schema: schema, value: value})
		}
	}
	if operation.writes() {
		command.Flags().BoolVar(&g.yes, "yes", false, "do not ask for the product slug when writing to live mode")
	}
	if operation.Has("query", "cursor") || operation.Has("query", "before") {
		command.Flags().BoolVar(&g.all, "all", false, "follow nextCursor and join the items of every page")
	}
	pathCompletions := []cobra.CompletionFunc{}
	for _, parameter := range operation.PathParameters() {
		pathCompletions = append(pathCompletions, d.completionFor(parameter.Completion))
	}
	command.ValidArgsFunction = func(cmd *cobra.Command, args []string, toComplete string) ([]cobra.Completion, cobra.ShellCompDirective) {
		if len(args) >= len(pathCompletions) || pathCompletions[len(args)] == nil {
			return nil, cobra.ShellCompDirectiveNoFileComp
		}
		return pathCompletions[len(args)](cmd, args, toComplete)
	}
	for _, parameter := range operation.Parameters {
		if complete := d.completionFor(parameter.Completion); parameter.In == "query" && complete != nil && command.Flags().Lookup(Kebab(parameter.Name)) != nil {
			_ = command.RegisterFlagCompletionFunc(Kebab(parameter.Name), complete)
		}
	}
	return command
}

func AddOperations(parent *cobra.Command, a *app.App, connect func(context.Context) (Caller, error), confirm ConfirmFunc) error {
	document, err := LoadDocument()
	if err != nil {
		return err
	}
	resources := map[string]*cobra.Command{}
	for _, operation := range document.Operations() {
		resource, _, _ := strings.Cut(operation.OperationID, ".")
		group := resources[resource]
		if group == nil {
			group = &cobra.Command{Use: Kebab(resource), Short: "Operations on " + strings.ReplaceAll(Kebab(resource), "-", " ")}
			resources[resource] = group
			parent.AddCommand(group)
		}
		group.AddCommand(document.command(a, operation, connect, confirm))
	}
	return nil
}

func Command() *cobra.Command {
	return &cobra.Command{
		Use:   "api",
		Short: "Every operation of the API, generated from the OpenAPI document of this release",
	}
}

var globalValueFlags = map[string]bool{"--profile": true, "--product": true, "--mode": true}

func withoutGlobalFlags(args []string) []string {
	for len(args) > 0 && strings.HasPrefix(args[0], "--") {
		skip := 1
		if globalValueFlags[args[0]] {
			skip = 2
		}
		args = args[min(skip, len(args)):]
	}
	return args
}

func WantsOperations(args []string) bool {
	args = withoutGlobalFlags(args)
	if len(args) > 0 && (args[0] == "api" || args[0] == "commands") {
		return true
	}
	if len(args) > 0 && strings.HasPrefix(args[0], "__complete") {
		rest := withoutGlobalFlags(args[1:])
		return len(rest) > 0 && rest[0] == "api"
	}
	return false
}
