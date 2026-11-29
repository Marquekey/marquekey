package mcp

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"maps"
	"net/http"
	"strings"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/auth"
	"github.com/marquekey/marquekey/apps/cli/internal/contexts"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

const confirmKey = "confirm"

type TargetView struct {
	Instance string `json:"instance"`
	Mode     string `json:"mode"`
	Product  string `json:"product,omitempty"`
	Resource string `json:"resource,omitempty"`
}

type RequestView struct {
	OperationID string `json:"operationId"`
	Method      string `json:"method"`
	Path        string `json:"path"`
	Body        any    `json:"body,omitempty"`
}

type Executor func(ctx context.Context, conn *auth.Connection, confirmationID string) (any, error)

type Action struct {
	Tool          string
	Values        map[string]string
	Target        TargetView
	Summary       string
	Effects       []string
	Request       RequestView
	TypeToConfirm string
	Irreversible  bool
	WritesLive    bool
	UserCommands  []Next
	Execute       Executor
}

type Pending struct {
	ID        string
	Action    *Action
	Profile   string
	Mode      string
	ExpiresAt time.Time
	Accepted  bool
	Used      bool
	Live      bool
	isRunning bool
}

type Preview struct {
	Status         string      `json:"status"`
	ConfirmationID string      `json:"confirmationId"`
	ExpiresAt      time.Time   `json:"expiresAt"`
	Target         TargetView  `json:"target"`
	Summary        string      `json:"summary"`
	Request        RequestView `json:"request"`
	Effects        []string    `json:"effects"`
	Confirmation   string      `json:"confirmation"`
	Next           []Next      `json:"next"`
}

const writeSentence = " Show the preview (target and effects) to the user and only after they approve call again with the same arguments plus confirmationId. Never run commands marked for the user yourself."

func (s *Server) spend(pending *Pending) {
	s.mu.Lock()
	defer s.mu.Unlock()
	pending.Used = true
	if s.pending[pending.ID] == pending {
		delete(s.pending, pending.ID)
	}
}

func (s *Server) keep(pending *Pending) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.Now()
	for id, entry := range s.pending {
		if entry.isRunning {
			continue
		}
		if entry.Used || !now.Before(entry.ExpiresAt) {
			delete(s.pending, id)
		}
	}
	s.pending[pending.ID] = pending
}

func expired(tool string) *Error {
	return &Error{
		Code:     "confirmation_expired",
		Message:  "this confirmationId is unknown, used or expired (they last 10 minutes and one MCP server process); ask for a new preview",
		Category: CategoryConflict,
		Next:     []Next{{Tool: tool, Arguments: map[string]any{}, Reason: "call again without confirmationId for a new preview"}},
	}
}

func presentValues(args *Args) map[string]string {
	values := map[string]string{}
	for name, raw := range args.values {
		if name == "confirmationId" || string(raw) == "null" {
			continue
		}
		var text string
		if json.Unmarshal(raw, &text) != nil {
			var decoded any
			_ = json.Unmarshal(raw, &decoded)
			canonical, _ := json.Marshal(decoded)
			text = string(canonical)
		}
		values[name] = text
	}
	return values
}

func mismatches(stored map[string]string, present map[string]string) []any {
	issues := []any{}
	for name, value := range present {
		if stored[name] != value {
			issues = append(issues, Issue{Path: name, Message: "the preview was for " + name + "=" + stored[name]})
		}
	}
	return issues
}

func mismatch(issues []any) *Error {
	return &Error{
		Code:     "confirmation_mismatch",
		Message:  "the arguments are not the ones of the preview; call with the same arguments (or only confirmationId), or ask for a new preview",
		Category: CategoryUsage,
		Issues:   issues,
	}
}

func declined() *Error {
	return &Error{Code: "declined", Message: "the user declined; nothing changed", Category: CategoryConflict}
}

func humanRequired(action *Action) *Error {
	return &Error{
		Code:     "human_confirmation_required",
		Message:  "this action cannot be undone and this client cannot ask the user in a form; the user has to run it",
		Category: CategoryUsage,
		Next:     action.UserCommands,
	}
}

func humanRequiredInLive(action *Action) *Error {
	return &Error{
		Code:     "human_confirmation_required",
		Message:  "this writes to live mode and this client cannot ask the user in a form; the user has to run it",
		Category: CategoryUsage,
		Next:     action.UserCommands,
	}
}

func needsPerson(pending *Pending) *Error {
	if pending.Action.Irreversible {
		return humanRequired(pending.Action)
	}
	if pending.Live {
		return humanRequiredInLive(pending.Action)
	}
	return nil
}

func liveDisabled() *Error {
	return &Error{
		Code:     "live_writes_disabled",
		Message:  "writes in live mode are disabled in this MCP server; the user can start it with --allow-live",
		Category: CategoryPermission,
	}
}

func askConfirmation(pending *Pending) *sdk.CallToolResult {
	action := pending.Action
	text := action.Summary + "?"
	if len(action.Effects) > 0 {
		text += " " + strings.Join(action.Effects, "; ") + "."
	}
	properties := map[string]any{"confirm": map[string]any{"type": "boolean", "title": "Confirm", "description": "Approve this change"}}
	required := []string{"confirm"}
	if action.TypeToConfirm != "" {
		text += " Type " + action.TypeToConfirm + " to confirm."
		properties["typeToConfirm"] = map[string]any{"type": "string", "title": "Type " + action.TypeToConfirm + " to confirm"}
		required = append(required, "typeToConfirm")
	}
	schema := map[string]any{"type": "object", "properties": properties, "required": required}
	return &sdk.CallToolResult{
		InputRequests: sdk.InputRequestMap{confirmKey: &sdk.ElicitParams{Message: text, RequestedSchema: schema}},
		RequestState:  pending.ID,
	}
}

func TargetMode(mode string, writesLive bool) string {
	if writesLive {
		return contexts.ModeLive
	}
	return mode
}

func (c *Call) guardLive(ctx context.Context, conn *auth.Connection, writesLive bool) (string, error) {
	mode, err := c.Mode(ctx, conn)
	if err != nil {
		return "", err
	}
	if TargetMode(mode, writesLive) == contexts.ModeLive && !c.Server.AllowLive {
		return "", liveDisabled()
	}
	return mode, nil
}

func (c *Call) target(conn *auth.Connection, mode string, resource string) TargetView {
	view := TargetView{Instance: instanceHost(conn), Mode: mode, Resource: resource}
	if c.Context != nil {
		view.Product = c.Context.Product
	}
	return view
}

func instanceHost(conn *auth.Connection) string {
	return strings.TrimPrefix(strings.TrimPrefix(conn.Target.Origin, "https://"), "http://")
}

func (c *Call) Propose(ctx context.Context, conn *auth.Connection, action *Action) (any, error) {
	mode, err := c.guardLive(ctx, conn, action.WritesLive)
	if err != nil {
		return nil, err
	}
	action.Target.Mode = TargetMode(mode, action.WritesLive)
	pending := &Pending{Action: action, Profile: c.Profile(), Mode: mode, Live: action.Target.Mode == contexts.ModeLive, ExpiresAt: c.Server.Now().Add(ConfirmationLifetime)}
	form := Elicitation(c.Request).Form
	if refused := needsPerson(pending); refused != nil && !form {
		return nil, refused
	}
	values := presentValues(c.Args)
	maps.Copy(values, action.Values)
	action.Values = values
	random := make([]byte, 16)
	_, _ = rand.Read(random)
	pending.ID = "mcf_" + hex.EncodeToString(random)
	c.Server.keep(pending)
	if form {
		return askConfirmation(pending), nil
	}
	return Preview{
		Status: "preview", ConfirmationID: pending.ID, ExpiresAt: pending.ExpiresAt, Target: action.Target,
		Summary: action.Summary, Request: action.Request, Effects: action.Effects, Confirmation: "second_call",
		Next: []Next{{Tool: action.Tool, Arguments: map[string]any{"confirmationId": pending.ID}, Reason: "only after the user approves this preview"}},
	}, nil
}

func (c *Call) Resume(ctx context.Context, tool string) (any, bool, error) {
	state := c.Request.Params.RequestState
	id := c.Args.String("confirmationId")
	if state == "" && id == "" {
		return nil, false, nil
	}
	if state == "" && c.Args.Err() != nil {
		return nil, true, c.Args.Err()
	}
	if state != "" {
		id = state
	}
	c.Server.mu.Lock()
	pending := c.Server.pending[id]
	isAvailable := pending != nil && !pending.Used && !pending.isRunning && c.Server.Now().Before(pending.ExpiresAt)
	if isAvailable {
		pending.isRunning = true
	}
	c.Server.mu.Unlock()
	if !isAvailable {
		return nil, true, expired(tool)
	}
	defer func() {
		c.Server.mu.Lock()
		pending.isRunning = false
		c.Server.mu.Unlock()
	}()
	if pending.Action.Tool != tool {
		return nil, true, expired(tool)
	}
	if state == "" {
		if issues := mismatches(pending.Action.Values, presentValues(c.Args)); len(issues) > 0 {
			return nil, true, mismatch(issues)
		}
	}
	if response, ok := c.Request.Params.InputResponses[confirmKey].(*sdk.ElicitResult); ok && state != "" {
		if err := c.answered(pending, response); err != nil {
			return nil, true, err
		}
		result, err := c.run(ctx, pending)
		return result, true, err
	}
	form := Elicitation(c.Request).Form
	if !pending.Accepted && form {
		return askConfirmation(pending), true, nil
	}
	if refused := needsPerson(pending); refused != nil && !pending.Accepted {
		return nil, true, refused
	}
	result, err := c.run(ctx, pending)
	return result, true, err
}

func (c *Call) answered(pending *Pending, response *sdk.ElicitResult) error {
	if response.Action != "accept" {
		c.Server.spend(pending)
		return declined()
	}
	confirmed, _ := response.Content["confirm"].(bool)
	typed, _ := response.Content["typeToConfirm"].(string)
	if !confirmed {
		c.Server.spend(pending)
		return declined()
	}
	if pending.Action.TypeToConfirm != "" && strings.TrimSpace(typed) != pending.Action.TypeToConfirm {
		c.Server.spend(pending)
		return mismatch([]any{Issue{Path: "typeToConfirm", Message: "the text is not " + pending.Action.TypeToConfirm}})
	}
	pending.Accepted = true
	return nil
}

func (c *Call) run(ctx context.Context, pending *Pending) (any, error) {
	conn, err := c.Connect(ctx)
	if err != nil {
		return nil, err
	}
	if pending.Profile != "" && conn.Target.Profile != pending.Profile {
		return nil, mismatch([]any{Issue{Path: "profile", Message: "the preview was made with the profile " + pending.Profile}})
	}
	mode, err := c.guardLive(ctx, conn, pending.Action.WritesLive)
	if err != nil {
		c.Server.spend(pending)
		return nil, err
	}
	if mode != pending.Mode {
		return nil, mismatch([]any{Issue{Path: "mode", Message: "the preview was made in " + pending.Mode + " mode and the context is now " + mode}})
	}
	conn.Client.Mode = pending.Mode
	pending.Accepted = true
	c.Server.spend(pending)
	return pending.Action.Execute(ctx, conn, pending.ID)
}

var irreversibleOperations = map[string]bool{"artifacts.yank": true, "artifacts.purge": true}

func Irreversible(method string, operationID string) bool {
	_, name, _ := strings.Cut(operationID, ".")
	return strings.EqualFold(method, http.MethodDelete) || name == "revoke" || irreversibleOperations[operationID]
}
