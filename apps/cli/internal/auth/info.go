package auth

import "time"

const (
	KindAPIKey     = "api_key"
	KindCLISession = "cli_session"
)

type CliInfo struct {
	API               string `json:"api"`
	MinimumCliVersion string `json:"minimumCliVersion"`
}

type CurrentCredential struct {
	Kind          string     `json:"kind"`
	ServerVersion string     `json:"serverVersion"`
	Role          *string    `json:"role"`
	Mode          string     `json:"mode"`
	ModeMax       *string    `json:"modeMax"`
	Expires       *time.Time `json:"expiresAt"`
	User          struct {
		ID    string `json:"id"`
		Name  string `json:"name"`
		Email string `json:"email"`
	} `json:"user"`
	Vendor struct {
		ID   string `json:"id"`
		Name string `json:"name"`
		Slug string `json:"slug"`
	} `json:"vendor"`
	KeyDetail *struct {
		ID        string   `json:"id"`
		Name      string   `json:"name"`
		KeyPrefix string   `json:"keyPrefix"`
		Scopes    []string `json:"scopes"`
	} `json:"keyDetail"`
	Session *struct {
		ID         string `json:"id"`
		AuthMethod string `json:"authMethod"`
		EmailLogin bool   `json:"emailLogin"`

		ReauthenticatedAt *time.Time `json:"reauthenticatedAt"`
		PendingReauth     bool       `json:"pendingReauth"`
	} `json:"session"`
}

func (c *CurrentCredential) ExpiresAt() time.Time {
	if c.Expires == nil {
		return time.Time{}
	}
	return *c.Expires
}
