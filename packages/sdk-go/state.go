package marquekey

import (
	"encoding/json"
	"maps"
	"regexp"
	"slices"
	"strconv"

	"marquekey.com/go/format"
)

const (
	stateVersion              = 1
	pendingDeactivationsMax   = 8
	serverStatusActive        = "active"
	serverStatusSuspended     = "suspended"
	serverStatusEnded         = "ended"
	serverStatusRevoked       = "revoked"
	serverReasonSuperseded    = "superseded"
	serverReasonEpochConflict = "epoch_conflict"
	serverReasonContractEnded = "contract_ended"
)

var (
	serverStatuses = []string{serverStatusActive, serverStatusSuspended, serverStatusEnded, serverStatusRevoked}
	seedPattern    = regexp.MustCompile(`^[A-Za-z0-9_-]{` + strconv.Itoa(format.SeedLength) + `}$`)
)

type savedIdentity struct {
	Seed string `json:"seed"`
}

type memory struct {
	MaxIat              int64            `json:"maxIat"`
	MaxSeenNow          int64            `json:"maxSeenNow,omitempty"`
	MaxIatBySub         map[string]int64 `json:"maxIatBySub"`
	MaxPubByChannelName map[string]int64 `json:"maxPubByChannelName,omitempty"`
	RecentReqs          []string         `json:"recentReqs,omitempty"`
}

type signedTarget struct {
	Sub   string `json:"sub"`
	Src   string `json:"src"`
	Epoch int64  `json:"epoch"`
}

type savedState struct {
	V                   int                                `json:"v"`
	Product             string                             `json:"product"`
	Identity            savedIdentity                      `json:"identity"`
	Epoch               int64                              `json:"epoch"`
	Memory              memory                             `json:"memory"`
	Revocations         map[string]format.StoredRevocation `json:"revocations"`
	Lkh                 string                             `json:"lkh,omitempty"`
	ActivationID        string                             `json:"activationId,omitempty"`
	Server              string                             `json:"server,omitempty"`
	Relay               string                             `json:"relay,omitempty"`
	Bundle              string                             `json:"bundle,omitempty"`
	Branding            string                             `json:"branding,omitempty"`
	Links               string                             `json:"links,omitempty"`
	RenewAfter          int64                              `json:"renewAfter,omitempty"`
	RenewSeconds        int64                              `json:"renewSeconds,omitempty"`
	ReactivateAfter     int64                              `json:"reactivateAfter,omitempty"`
	ServerStatus        string                             `json:"serverStatus,omitempty"`
	ServerReason        string                             `json:"serverReason,omitempty"`
	ServerEpoch         int64                              `json:"serverEpoch,omitempty"`
	Paused              bool                               `json:"paused,omitempty"`
	PendingDeactivation []signedTarget                     `json:"pendingDeactivation,omitempty"`
	RequestKeys         map[string]string                  `json:"requestKeys,omitempty"`
	LeaseKind           string                             `json:"leaseKind,omitempty"`
	Released            *signedTarget                      `json:"released,omitempty"`
	TrialNonce          string                             `json:"trialNonce,omitempty"`
	UpdateChannel       string                             `json:"updateChannel,omitempty"`
}

type identity struct {
	key *format.SeedKey
	jkt string
}

func (s *savedState) clone() *savedState {
	next := *s
	next.Memory.MaxIatBySub = maps.Clone(s.Memory.MaxIatBySub)
	next.Memory.MaxPubByChannelName = maps.Clone(s.Memory.MaxPubByChannelName)
	next.Memory.RecentReqs = slices.Clone(s.Memory.RecentReqs)
	next.Revocations = maps.Clone(s.Revocations)
	next.PendingDeactivation = slices.Clone(s.PendingDeactivation)
	next.RequestKeys = maps.Clone(s.RequestKeys)
	if s.Released != nil {
		released := *s.Released
		next.Released = &released
	}
	return &next
}

func (s *savedState) withoutDocument() *savedState {
	next := s.clone()
	next.Lkh, next.ActivationID, next.Bundle = "", "", ""
	next.RenewAfter, next.RenewSeconds = 0, 0
	next.ServerStatus, next.ServerReason, next.ServerEpoch = "", "", 0
	next.Paused = false
	next.LeaseKind, next.Released = "", nil
	return next
}

func (s *savedState) formatState() format.State {
	return format.State{
		MaxIat:              s.Memory.MaxIat,
		MaxSeenNow:          s.Memory.MaxSeenNow,
		Revocations:         s.Revocations,
		MaxIatBySub:         s.Memory.MaxIatBySub,
		MaxPubByChannelName: s.Memory.MaxPubByChannelName,
		RecentReqs:          s.Memory.RecentReqs,
	}
}

func (s *savedState) remember(state format.State) {
	s.Memory = memory{
		MaxIat:              state.MaxIat,
		MaxSeenNow:          state.MaxSeenNow,
		MaxIatBySub:         maps.Clone(state.MaxIatBySub),
		MaxPubByChannelName: maps.Clone(state.MaxPubByChannelName),
		RecentReqs:          slices.Clone(state.RecentReqs),
	}
	if len(s.Memory.MaxPubByChannelName) == 0 {
		s.Memory.MaxPubByChannelName = nil
	}
	if len(s.Memory.RecentReqs) == 0 {
		s.Memory.RecentReqs = nil
	}
	s.Revocations = maps.Clone(state.Revocations)
}

func sameMemory(a, b *savedState) bool {
	return a.Memory.MaxIat == b.Memory.MaxIat &&
		a.Memory.MaxSeenNow == b.Memory.MaxSeenNow &&
		maps.Equal(a.Memory.MaxIatBySub, b.Memory.MaxIatBySub) &&
		maps.Equal(a.Memory.MaxPubByChannelName, b.Memory.MaxPubByChannelName) &&
		slices.Equal(a.Memory.RecentReqs, b.Memory.RecentReqs) &&
		maps.Equal(a.Revocations, b.Revocations)
}

func encodeState(state *savedState) (string, error) {
	next := *state
	next.V = stateVersion
	data, err := json.Marshal(next)
	return string(data), err
}

func isCounter(value int64) bool {
	return format.IsCounter(value)
}

func (s *savedState) valid() bool {
	counters := []int64{s.Epoch, s.Memory.MaxIat, s.Memory.MaxSeenNow, s.RenewAfter, s.RenewSeconds, s.ReactivateAfter, s.ServerEpoch}
	if s.V != stateVersion || !seedPattern.MatchString(s.Identity.Seed) ||
		slices.ContainsFunc(counters, func(value int64) bool { return !isCounter(value) }) {
		return false
	}
	if s.Lkh != "" && !format.IsThumbprint(s.Lkh) || s.ServerStatus != "" && !slices.Contains(serverStatuses, s.ServerStatus) {
		return false
	}
	if s.Server != "" && !isServerURL(s.Server) || s.Relay != "" && !isServerURL(s.Relay) || len(s.PendingDeactivation) > pendingDeactivationsMax {
		return false
	}
	if !isLeaseKind(s.LeaseKind) || s.Released != nil && (!isServerURL(s.Released.Src) || !isCounter(s.Released.Epoch)) {
		return false
	}
	for _, pending := range s.PendingDeactivation {
		if !isServerURL(pending.Src) || !isCounter(pending.Epoch) {
			return false
		}
	}
	for request, lkh := range s.RequestKeys {
		if !format.IsThumbprint(request) || !format.IsThumbprint(lkh) {
			return false
		}
	}
	for kid := range s.Revocations {
		if !format.IsThumbprint(kid) {
			return false
		}
	}
	return true
}

func decodeState(data string, product string) (*savedState, error) {
	var state savedState
	if err := json.Unmarshal([]byte(data), &state); err != nil {
		return nil, invalidConfig("Storage", err)
	}
	if !state.valid() || state.Product != product {
		return nil, invalidConfig("Storage", nil)
	}
	if state.Memory.MaxIatBySub == nil {
		state.Memory.MaxIatBySub = map[string]int64{}
	}
	if state.Revocations == nil {
		state.Revocations = map[string]format.StoredRevocation{}
	}
	return &state, nil
}

func newIdentity() (savedIdentity, error) {
	seed, _, err := format.GenerateSigningKey()
	if err != nil {
		return savedIdentity{}, err
	}
	return savedIdentity{Seed: seed}, nil
}

func openIdentity(saved savedIdentity) (identity, error) {
	key, err := format.ParseSeed(saved.Seed)
	if err != nil {
		return identity{}, invalidConfig("Storage", err)
	}
	jkt, err := format.Thumbprint(key.PublicKeyBytes())
	if err != nil {
		return identity{}, invalidConfig("Storage", err)
	}
	return identity{key: key, jkt: jkt}, nil
}
