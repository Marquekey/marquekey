package mcp

import (
	"context"
	"net/http"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/auth"
	"github.com/marquekey/marquekey/apps/cli/internal/output"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

type credentialView struct {
	Kind      string     `json:"kind,omitempty"`
	User      string     `json:"user,omitempty"`
	Vendor    string     `json:"vendor,omitempty"`
	Role      string     `json:"role,omitempty"`
	Mode      string     `json:"mode,omitempty"`
	ModeMax   string     `json:"modeMax,omitempty"`
	APIKey    string     `json:"apiKey,omitempty"`
	ExpiresAt *time.Time `json:"expiresAt,omitempty"`
	Error     *Error     `json:"error,omitempty"`
}

type elicitationView struct {
	Form bool `json:"form"`
	URL  bool `json:"url"`
}

type clientView struct {
	Name            string          `json:"name,omitempty"`
	Version         string          `json:"version,omitempty"`
	ProtocolVersion string          `json:"protocolVersion,omitempty"`
	Elicitation     elicitationView `json:"elicitation"`
}

type contextResult struct {
	Context    *output.Context `json:"context"`
	Credential credentialView  `json:"credential"`
	AllowLive  bool            `json:"allowLive"`
	Client     clientView      `json:"client"`
}

func Elicitation(req *sdk.CallToolRequest) elicitationView {
	capabilities := req.ClientCapabilities()
	if capabilities == nil || capabilities.Elicitation == nil {
		return elicitationView{}
	}
	elicitation := capabilities.Elicitation
	return elicitationView{Form: elicitation.Form != nil || elicitation.URL == nil, URL: elicitation.URL != nil}
}

var getContextSpec = Spec{
	Name:        "get_context",
	Title:       "Context",
	Description: "Shows the instance, credential, product and mode the tools act on, whether live writes are allowed and what the client supports. Use it first, or when a tool fails. Changes nothing.",
	Result:      []string{"context", "credential", "allowLive", "client"},
	ReadOnly:    true,
	Idempotent:  true,
}

func getContext(ctx context.Context, c *Call) (any, error) {
	if err := c.Args.Err(); err != nil {
		return nil, err
	}
	result := &contextResult{AllowLive: c.Server.AllowLive, Client: clientView{ProtocolVersion: c.Request.ProtocolVersion(), Elicitation: Elicitation(c.Request)}}
	if info := c.Request.ClientInfo(); info != nil {
		result.Client.Name, result.Client.Version = Clip(info.Name, maxClientField), Clip(info.Version, maxClientField)
	}
	conn, err := c.Connect(ctx)
	if err != nil {
		result.Credential.Error = ToError(err, c.NextContext())
		return result, nil
	}
	var credential auth.CurrentCredential
	if err := conn.JSON(ctx, http.MethodGet, "/v1/credentials/current", nil, &credential); err != nil {
		result.Credential.Error = ToError(err, c.NextContext())
		return result, nil
	}
	view := credentialView{Kind: credential.Kind, User: credential.User.Email, Vendor: credential.Vendor.Slug, Mode: credential.Mode}
	if credential.Role != nil {
		view.Role = *credential.Role
	}
	if credential.ModeMax != nil {
		view.ModeMax = *credential.ModeMax
	}
	if credential.KeyDetail != nil {
		view.APIKey = credential.KeyDetail.Name
	}
	if expires := credential.ExpiresAt(); !expires.IsZero() {
		view.ExpiresAt = &expires
	}
	result.Credential = view
	_, _ = c.Mode(ctx, conn)
	result.Context = c.Context
	return result, nil
}
