package mcp

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"

	"github.com/marquekey/marquekey/apps/cli/internal/api"
	"github.com/marquekey/marquekey/apps/cli/internal/auth"
)

const (
	idempotencyKey = "idempotency-key"
)

var synonyms = map[string][]string{
	"delete": {"remove", "purge"}, "remove": {"delete"}, "purge": {"delete"},
	"key": {"license"}, "instance": {"activation"}, "activation": {"instance"},
	"client": {"customer"}, "customer": {"client"}, "log": {"request"},
}

var wordSplit = regexp.MustCompile(`[a-z]+|[0-9]+`)
var camel = regexp.MustCompile(`([a-z0-9])([A-Z])`)

func tokens(text string) []string {
	words := wordSplit.FindAllString(strings.ToLower(camel.ReplaceAllString(text, "$1 $2")), -1)
	out := []string{}
	for _, word := range words {
		out = append(out, strings.TrimSuffix(word, "s"))
	}
	return out
}

type indexed struct {
	operation *api.Operation
	weights   map[string]int
	excluded  string
}

type Index struct {
	document   *api.Document
	operations []*indexed
	byID       map[string]*indexed
}

func NewIndex(document *api.Document) *Index {
	index := &Index{document: document, byID: map[string]*indexed{}}
	for _, operation := range document.Operations() {
		weights := map[string]int{}
		add := func(text string, weight int) {
			for _, token := range tokens(text) {
				weights[token] = max(weights[token], weight)
			}
		}
		add(operation.OperationID, 3)
		add(operation.Summary, 2)
		add(operation.Path, 1)
		for _, tag := range operation.Tags {
			add(tag, 1)
		}
		for _, parameter := range operation.Parameters {
			add(parameter.Name, 1)
		}
		excluded := ""
		if slices.Contains(foreignCredentialPolicies, operation.AuthPolicy) {
			excluded = "credential"
		}
		if excluded == "" && len(operation.Secrets) > 0 {
			excluded = "secrets"
		}
		if _, isStream := operation.Responses["200"].Content["text/event-stream"]; excluded == "" && isStream {
			excluded = "stream"
		}
		item := &indexed{operation: operation, weights: weights, excluded: excluded}
		index.operations = append(index.operations, item)
		index.byID[operation.OperationID] = item
	}
	return index
}

func (i *Index) Search(query string) []*indexed {
	type scored struct {
		item  *indexed
		score int
	}
	results := []scored{}
	words := tokens(query)
	for _, item := range i.operations {
		score := 0
		for _, word := range words {
			best := item.weights[word]
			for _, synonym := range synonyms[word] {
				best = max(best, item.weights[strings.TrimSuffix(synonym, "s")])
			}
			score += best
		}
		if score > 0 {
			results = append(results, scored{item, score})
		}
	}
	sort.SliceStable(results, func(a, b int) bool {
		if results[a].score != results[b].score {
			return results[a].score > results[b].score
		}
		return results[a].item.operation.OperationID < results[b].item.operation.OperationID
	})
	list := []*indexed{}
	for _, result := range results {
		list = append(list, result.item)
	}
	return list
}

func Writes(operation *api.Operation) bool {
	if operation.Method == http.MethodGet || operation.Method == http.MethodHead {
		return false
	}
	return !operation.ReadOnly
}

func WritesLive(operation *api.Operation) bool {
	return operation.Writes == "live"
}

var bearerPolicies = []string{
	"public", "optionalSession", "requireAnyCredential", "requireCredential",
	"requirePendingSession", "requireProviderTeam", "requireSession", "requireVendorTeam",
}

var foreignCredentialPolicies = []string{"requireInstanceSignature", "requireExchangeToken"}

func (s *Server) index() (*Index, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.operations != nil {
		return s.operations, nil
	}
	document, err := api.LoadDocument()
	if err != nil {
		return nil, err
	}
	s.operations = NewIndex(document)
	return s.operations, nil
}

func shellQuote(text string) string {
	return "'" + strings.ReplaceAll(text, "'", `'\''`) + "'"
}

var (
	shellSafe = regexp.MustCompile(`^[A-Za-z0-9_./:=@,+-]+$`)
	idFormat  = regexp.MustCompile(`^[a-z]{2,5}_[0-7][0-9A-HJKMNP-TV-Z]{25}$`)
)

func shellWord(text string) string {
	if shellSafe.MatchString(text) {
		return text
	}
	return shellQuote(text)
}

func (c *Call) CLICommand(operation *api.Operation, params map[string]any, body map[string]any, mode string) (string, *Error) {
	resource, name, _ := strings.Cut(operation.OperationID, ".")
	words := []string{c.App.Name, "api", api.Kebab(resource), api.Kebab(name)}
	issues := []any{}
	for _, parameter := range operation.PathParameters() {
		value, ok := params[parameter.Name]
		if !ok {
			words = append(words, "<"+parameter.Name+">")
			continue
		}
		text := fmt.Sprint(value)
		if parameter.Schema != nil && parameter.Schema.ID && !idFormat.MatchString(text) {
			issues = append(issues, Issue{Path: "params." + parameter.Name, Message: "must be an id from an earlier result, like lic_01J..."})
			continue
		}
		words = append(words, shellWord(text))
	}
	if len(issues) > 0 {
		return "", &Error{Code: "invalid_arguments", Message: "the arguments are not valid; fix the issues and call again", Category: CategoryUsage, Issues: issues}
	}
	for _, parameter := range operation.Parameters {
		if value, ok := params[parameter.Name]; ok && parameter.In == "query" {
			words = append(words, "--"+api.Kebab(parameter.Name), shellWord(fmt.Sprint(value)))
		}
	}
	if len(operation.Secrets) > 0 {
		words = append(words, "--body", "-")
	} else if len(body) > 0 {
		encoded, _ := json.Marshal(body)
		words = append(words, "--body", shellQuote(string(encoded)))
	}
	if mode != "" {
		words = append(words, "--mode", shellWord(mode))
	}
	return strings.Join(words, " "), nil
}

func (c *Call) notAvailable(item *indexed) *Error {
	if item.excluded == "credential" {
		return &Error{
			Code:     "operation_not_available_in_mcp",
			Message:  item.operation.OperationID + " is not available in the MCP: it accepts only the signed request of an instance or a reseller exchange token, never the credential of the CLI",
			Category: CategoryUsage,
		}
	}
	params := c.Args.Object("params")
	if params == nil {
		params = map[string]any{}
	}
	command, invalid := c.CLICommand(item.operation, params, nil, "")
	if invalid != nil {
		return invalid
	}
	reason := "it carries secret values (" + strings.Join(item.operation.Secrets, ", ") + "), which never pass through the MCP; run it in your terminal"
	if item.excluded == "stream" {
		reason = "it streams without end; run it in your terminal"
	}
	return &Error{
		Code: "operation_not_available_in_mcp", Message: item.operation.OperationID + " is not available in the MCP: " + reason, Category: CategoryUsage,
		Next: []Next{{Command: command, For: ForUser, Reason: reason}},
	}
}

var searchSpec = Spec{
	Name:        "search_operations",
	Title:       "Search API operations",
	Description: "Searches every operation of the API by text and says, for each one, whether it writes (use call_operation) or reads (use read_operation). Changes nothing.",
	Input: map[string]any{
		"query": StringArg("Required. What you want to do, like suspend license or list webhooks."),
		"limit": IntegerArg("Default 10, max 25."),
	},
	Required:   []string{"query"},
	Result:     []string{"operations"},
	ReadOnly:   true,
	Idempotent: true,
}

func searchOperations(ctx context.Context, c *Call) (any, error) {
	c.Args.Require("query")
	query, limit := c.Args.String("query"), c.Args.Int("limit", 10)
	if err := c.Args.Err(); err != nil {
		return nil, err
	}
	limit = ClampLimit(limit, 25, "limit", &c.Warnings)
	index, err := c.Server.index()
	if err != nil {
		return nil, err
	}
	results := []map[string]any{}
	warned := map[string]bool{}
	for _, item := range index.Search(query) {
		if len(results) >= limit {
			break
		}
		if item.excluded != "" {
			if !warned[item.excluded] {
				warned[item.excluded] = true
				if next := c.notAvailable(item).Next; len(next) > 0 {
					c.Warn("operation_excluded", item.operation.OperationID+" matches but is not available in the MCP: "+next[0].Command)
				}
			}
			continue
		}
		operation := item.operation
		result := map[string]any{"operationId": operation.OperationID, "method": operation.Method, "path": operation.Path, "writes": Writes(operation)}
		if operation.Summary != "" {
			result["summary"] = Clip(operation.Summary, MaxSummaryText)
		}
		if operation.DashboardOnly() {
			result["dashboardOnly"] = true
		}
		results = append(results, result)
	}
	return map[string]any{"operations": results}, nil
}

var describeSpec = Spec{
	Name:        "describe_operation",
	Title:       "Describe API operation",
	Description: "Describes one API operation: path and query parameters, body fields, response keys, pagination and a ready example call. Changes nothing.",
	Input: map[string]any{
		"operationId": StringArg("Required, from search_operations."),
	},
	Required:   []string{"operationId"},
	Result:     []string{"operationId", "method", "path", "summary", "writes", "dashboardOnly", "parameters", "body", "response", "paginated", "example"},
	ReadOnly:   true,
	Idempotent: true,
}

func (i *Index) field(schema *api.Schema, depth int) map[string]any {
	resolved := i.document.Resolve(schema)
	for _, variant := range resolved.AnyOf {
		if candidate := i.document.Resolve(variant); candidate.Type != "null" {
			resolved = candidate
			break
		}
	}
	field := map[string]any{"type": resolved.Type}
	if len(resolved.Enum) > 0 {
		field["enum"] = resolved.Enum
	}
	if resolved.Desc != "" {
		field["description"] = Clip(resolved.Desc, MaxSummaryText)
	}
	if depth < 2 && len(resolved.Properties) > 0 {
		properties := map[string]any{}
		for name, property := range resolved.Properties {
			child := i.field(property, depth+1)
			child["required"] = slices.Contains(resolved.Required, name)
			properties[name] = child
		}
		field["properties"] = properties
	}
	return field
}

func (i *Index) item(c *Call, id string) (*indexed, error) {
	item := i.byID[id]
	if item == nil {
		suggestions := []string{}
		for name := range i.byID {
			if strings.EqualFold(strings.Split(name, ".")[0], strings.Split(id, ".")[0]) {
				suggestions = append(suggestions, name)
			}
		}
		sort.Strings(suggestions)
		return nil, &Error{Code: "not_found", Message: id + " is not an operation of this release", Category: CategoryNotFound, Suggestions: suggestions[:min(5, len(suggestions))],
			Next: []Next{{Tool: "search_operations", Arguments: map[string]any{"query": strings.ReplaceAll(id, ".", " ")}, Reason: "search it"}}}
	}
	if item.excluded != "" {
		return nil, c.notAvailable(item)
	}
	return item, nil
}

func describeOperation(ctx context.Context, c *Call) (any, error) {
	c.Args.Require("operationId")
	id := c.Args.String("operationId")
	if err := c.Args.Err(); err != nil {
		return nil, err
	}
	index, err := c.Server.index()
	if err != nil {
		return nil, err
	}
	item, err := index.item(c, id)
	if err != nil {
		return nil, err
	}
	operation := item.operation
	parameters := []map[string]any{}
	example := map[string]any{}
	for _, parameter := range operation.Parameters {
		if parameter.In == "header" {
			continue
		}
		entry := map[string]any{"name": parameter.Name, "in": parameter.In, "required": parameter.Required || parameter.In == "path"}
		if parameter.Schema != nil {
			resolved := index.document.Resolve(parameter.Schema)
			entry["type"] = resolved.Type
			if len(resolved.Enum) > 0 {
				entry["enum"] = resolved.Enum
			}
		}
		if parameter.Description != "" {
			entry["description"] = Clip(parameter.Description, MaxSummaryText)
		}
		if parameter.In == "path" {
			example[parameter.Name] = "<" + parameter.Name + ">"
		}
		parameters = append(parameters, entry)
	}
	result := map[string]any{
		"operationId": operation.OperationID, "method": operation.Method, "path": operation.Path, "summary": operation.Summary,
		"writes": Writes(operation), "dashboardOnly": operation.DashboardOnly(), "parameters": parameters,
		"paginated": operation.Has("query", "cursor"),
	}
	tool := "read_operation"
	if Writes(operation) {
		tool = "call_operation"
	}
	arguments := map[string]any{"operationId": operation.OperationID, "params": example}
	if kind, schema := operation.BodyType(); kind == "application/json" {
		body := index.field(schema, 0)
		result["body"] = body["properties"]
		arguments["body"] = map[string]any{}
	}
	for _, status := range []string{"200", "201", "202"} {
		content, ok := operation.Responses[status].Content["application/json"]
		if !ok {
			continue
		}
		keys := []string{}
		for name := range index.document.Resolve(content.Schema).Properties {
			keys = append(keys, name)
		}
		sort.Strings(keys)
		result["response"] = keys
	}
	result["example"] = map[string]any{"tool": tool, "arguments": arguments}
	return result, nil
}

var operationArgs = map[string]any{
	"operationId": StringArg("Required, from search_operations."),
	"params":      ObjectArg("Path and query parameters, by name."),
	"body":        ObjectArg("The JSON body."),
	"fields":      ListArg("Only these top-level keys (of each item of a list)."),
}

var readSpec = Spec{
	Name:        "read_operation",
	Title:       "Read through the API",
	Description: "Runs an API operation that only reads (GET, or a POST marked read-only) and returns its trimmed response, without confirmation. An operation that writes is rejected: use call_operation.",
	Input: mergeArgs(operationArgs, map[string]any{
		"all":    BooleanArg("Follow nextCursor up to 5 pages and join the data. Default false."),
		"cursor": StringArg("nextCursor of the previous call."),
	}),
	Required:   []string{"operationId"},
	Result:     []string{"response", "truncated", "nextCursor"},
	ReadOnly:   true,
	Idempotent: true,
}

var callSpec = Spec{
	Name:        "call_operation",
	Title:       "Write through the API",
	Description: "Runs an API operation that writes, after the user confirms; a read is rejected (use read_operation)." + writeSentence,
	Input: mergeArgs(operationArgs, map[string]any{
		"confirmationId": StringArg("The confirmationId of the preview, after the user approved it."),
	}),
	Required:    []string{"operationId"},
	Result:      []string{"status", "confirmationId", "target", "summary", "response", "next"},
	Destructive: true,
}

func mergeArgs(base map[string]any, extra map[string]any) map[string]any {
	merged := map[string]any{}
	for key, value := range base {
		merged[key] = value
	}
	for key, value := range extra {
		merged[key] = value
	}
	return merged
}

func scalar(value any) string {
	switch typed := value.(type) {
	case string:
		return typed
	case float64:
		return strconv.FormatFloat(typed, 'f', -1, 64)
	}
	return fmt.Sprint(value)
}

func buildRequest(operation *api.Operation, params map[string]any, body map[string]any) (api.Request, error) {
	path := operation.Path
	for _, parameter := range operation.PathParameters() {
		value, ok := params[parameter.Name]
		if !ok {
			return api.Request{}, &Error{Code: "invalid_arguments", Message: "params." + parameter.Name + " is required", Category: CategoryUsage, Issues: []any{Issue{Path: "params." + parameter.Name, Message: "required"}}}
		}
		id := scalar(value)
		if id == "" || id == "." || id == ".." {
			return api.Request{}, &Error{Code: "invalid_arguments", Message: "params." + parameter.Name + " is not an id", Category: CategoryUsage, Issues: []any{Issue{Path: "params." + parameter.Name, Message: "use an id from an earlier result"}}}
		}
		path = strings.Replace(path, "{"+parameter.Name+"}", url.PathEscape(id), 1)
	}
	request := api.Request{Method: operation.Method, Path: path, Query: url.Values{}}
	for _, parameter := range operation.Parameters {
		value, ok := params[parameter.Name]
		if parameter.In != "query" || !ok {
			continue
		}
		if list, isList := value.([]any); isList {
			for _, item := range list {
				request.Query.Add(parameter.Name, scalar(item))
			}
			continue
		}
		request.Query.Set(parameter.Name, scalar(value))
	}
	if kind, _ := operation.BodyType(); kind == "application/json" && (body != nil || operation.Method != http.MethodGet) {
		if body == nil {
			body = map[string]any{}
		}
		request.Body = body
	}
	return request, nil
}

func keep(value any, fields []string) any {
	if len(fields) == 0 {
		return value
	}
	object, ok := value.(map[string]any)
	if !ok {
		return value
	}
	if items, ok := object["data"].([]any); ok {
		kept := []any{}
		for _, item := range items {
			kept = append(kept, keep(item, fields))
		}
		object["data"] = kept
		return object
	}
	filtered := map[string]any{}
	for _, field := range fields {
		if value, ok := object[field]; ok {
			filtered[field] = value
		}
	}
	return filtered
}

func clipStrings(value any) any {
	switch typed := value.(type) {
	case string:
		return Clip(typed, MaxErrorText)
	case map[string]any:
		for key, item := range typed {
			typed[key] = clipStrings(item)
		}
	case []any:
		for index, item := range typed {
			typed[index] = clipStrings(item)
		}
	}
	return value
}

type operationCall struct {
	operation *api.Operation
	conn      *auth.Connection
	params    map[string]any
	body      map[string]any
	fields    []string
}

func (c *Call) operationScope(ctx context.Context, tool string) (*operationCall, error) {
	c.Args.Require("operationId")
	id, params, body, fields := c.Args.String("operationId"), c.Args.Object("params"), c.Args.Object("body"), c.Args.Strings("fields")
	if err := c.Args.Err(); err != nil {
		return nil, err
	}
	index, err := c.Server.index()
	if err != nil {
		return nil, err
	}
	item, err := index.item(c, id)
	if err != nil {
		return nil, err
	}
	operation := item.operation
	if params == nil {
		params = map[string]any{}
	}
	arguments := map[string]any{"operationId": id, "params": params}
	if body != nil {
		arguments["body"] = body
	}
	if Writes(operation) && tool == "read_operation" {
		return nil, &Error{Code: "invalid_arguments", Message: id + " writes; use call_operation, which asks the user to confirm", Category: CategoryUsage, Next: []Next{{Tool: "call_operation", Arguments: arguments, Reason: "the same call, with confirmation"}}}
	}
	if !Writes(operation) && tool == "call_operation" {
		return nil, &Error{Code: "invalid_arguments", Message: id + " only reads; use read_operation, without confirmation", Category: CategoryUsage, Next: []Next{{Tool: "read_operation", Arguments: arguments, Reason: "the same call, without confirmation"}}}
	}
	conn, err := c.Connect(ctx)
	if err != nil {
		return nil, err
	}
	return &operationCall{operation: operation, conn: conn, params: params, body: body, fields: fields}, nil
}

func readOperation(ctx context.Context, c *Call) (any, error) {
	all, cursor := c.Args.Bool("all"), c.Args.String("cursor")
	scope, err := c.operationScope(ctx, "read_operation")
	if err != nil {
		return nil, err
	}
	params := scope.params
	if cursor != "" {
		params["cursor"] = cursor
	}
	if scope.operation.Has("query", "limit") && params["limit"] == nil {
		params["limit"] = DefaultListSize
	}
	request, err := buildRequest(scope.operation, params, scope.body)
	if err != nil {
		return nil, err
	}
	var response any
	if err := scope.conn.Call(ctx, request, &response); err != nil {
		return nil, err
	}
	for pages := 1; all && pages < MaxReadPages; pages++ {
		object, _ := response.(map[string]any)
		next, _ := object["nextCursor"].(string)
		if next == "" {
			break
		}
		request.Query.Set("cursor", next)
		var more map[string]any
		if err := scope.conn.Call(ctx, request, &more); err != nil {
			return nil, err
		}
		items, _ := object["data"].([]any)
		extra, _ := more["data"].([]any)
		object["data"], object["nextCursor"] = append(items, extra...), more["nextCursor"]
	}
	result := map[string]any{"response": clipStrings(keep(response, scope.fields))}
	if object, ok := response.(map[string]any); ok && object["nextCursor"] != nil {
		result["nextCursor"], result["truncated"] = object["nextCursor"], true
	}
	return result, nil
}

func callOperation(ctx context.Context, c *Call) (any, error) {
	if result, handled, err := c.Resume(ctx, "call_operation"); handled {
		return result, err
	}
	scope, err := c.operationScope(ctx, "call_operation")
	if err != nil {
		return nil, err
	}
	operation, conn := scope.operation, scope.conn
	request, err := buildRequest(operation, scope.params, scope.body)
	if err != nil {
		return nil, err
	}
	contextMode, err := c.Mode(ctx, conn)
	if err != nil {
		return nil, err
	}
	writesLive := WritesLive(operation)
	mode := TargetMode(contextMode, writesLive)
	irreversible := Irreversible(operation.Method, operation.OperationID)
	typed := ""
	if irreversible {
		candidates := []string{}
		for _, parameter := range operation.PathParameters() {
			if value, ok := scope.params[parameter.Name]; ok {
				candidates = append(candidates, scalar(value))
			}
		}
		typed = append(candidates, operation.OperationID)[0]
	}
	encodedParams, _ := json.Marshal(scope.params)
	encodedBody, _ := json.Marshal(scope.body)
	values := map[string]string{"operationId": operation.OperationID, "params": string(encodedParams), "body": string(encodedBody)}
	if scope.body == nil {
		values["body"] = "null"
	}
	effects := []string{operation.Method + " " + request.Path + " in " + mode + " mode"}
	if operation.Summary != "" {
		effects = append(effects, operation.Summary)
	}
	if writesLive && contextMode != mode {
		effects = append(effects, "it changes live mode even though the context is in "+contextMode+" mode")
	}
	if irreversible {
		effects = append(effects, "it cannot be undone")
	}
	if operation.DashboardOnly() {
		effects = append(effects, "the API accepts it only from a person signed in to the dashboard")
	}
	command, invalid := c.CLICommand(operation, scope.params, scope.body, contextMode)
	if invalid != nil {
		return nil, invalid
	}
	return c.Propose(ctx, conn, &Action{
		Tool: "call_operation", Values: values,
		Target:        c.target(conn, mode, operation.OperationID),
		Summary:       operation.OperationID + " (" + operation.Method + " " + request.Path + ") in " + mode + " mode on " + instanceHost(conn),
		Effects:       effects,
		Request:       RequestView{OperationID: operation.OperationID, Method: operation.Method, Path: request.Path, Body: scope.body},
		TypeToConfirm: typed,
		Irreversible:  irreversible,
		WritesLive:    writesLive,
		UserCommands:  []Next{{Command: command, For: ForUser, Reason: "run it yourself with your profile for " + instanceHost(conn)}},
		Execute:       operationExecutor(operation, request, scope.fields),
	})
}

func operationExecutor(operation *api.Operation, request api.Request, fields []string) Executor {
	return func(ctx context.Context, conn *auth.Connection, confirmationID string) (any, error) {
		call := request
		if operation.Has("header", idempotencyKey) {
			call.Headers = http.Header{"Idempotency-Key": {confirmationID}}
		}
		var response any
		if err := conn.Call(ctx, call, &response); err != nil {
			return nil, err
		}
		return map[string]any{"status": "done", "response": clipStrings(keep(response, fields))}, nil
	}
}
