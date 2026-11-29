package marquekey

import (
	"time"
)

type State string

const (
	StateValid      State = "valid"
	StateGrace      State = "grace"
	StateExpired    State = "expired"
	StateUnlicensed State = "unlicensed"
	StatePaused     State = "paused"
)

type Feature = string

type LimitKey = string

type Config struct {
	Product        string
	PublicKeys     []string
	DevPublicKey   string
	Server         string
	Storage        Storage
	UpgradeURL     string
	AutoRefresh    bool
	Clock          func() time.Time
	RevokedIssuers []string
	Version        string
}

type TrialOptions struct {
	ReturnURL string
	Email     string
}
