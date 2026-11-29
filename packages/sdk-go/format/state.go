package format

import (
	"maps"
	"slices"
	"strings"
)

type StoredRevocation struct {
	Seq   int64  `json:"seq"`
	Token string `json:"token"`
}

type State struct {
	MaxIat              int64                       `json:"maxIat"`
	MaxSeenNow          int64                       `json:"maxSeenNow"`
	Revocations         map[string]StoredRevocation `json:"revocations"`
	MaxIatBySub         map[string]int64            `json:"maxIatBySub"`
	MaxPubByChannelName map[string]int64            `json:"maxPubByChannelName"`
	RecentReqs          []string                    `json:"recentReqs"`
}

func (s State) clone() State {
	return State{
		MaxIat:              s.MaxIat,
		MaxSeenNow:          s.MaxSeenNow,
		Revocations:         nonNilMap(maps.Clone(s.Revocations)),
		MaxIatBySub:         nonNilMap(maps.Clone(s.MaxIatBySub)),
		MaxPubByChannelName: nonNilMap(maps.Clone(s.MaxPubByChannelName)),
		RecentReqs:          nonNil(slices.Clone(s.RecentReqs)),
	}
}

func isChannelName(key string) bool {
	channel, name, found := strings.Cut(key, "/")
	return found && isSlug(channel) && isSlug(name)
}

func isValidRevocations(revocations map[string]StoredRevocation) bool {
	for kid, stored := range revocations {
		if !isThumbprint(kid) || !isCounter(stored.Seq) {
			return false
		}
	}
	return true
}

func (s State) valid() bool {
	if !isCounter(s.MaxIat) || !isCounter(s.MaxSeenNow) || len(s.RecentReqs) > limitRecentReqs || !isValidRevocations(s.Revocations) {
		return false
	}
	for sub, iat := range s.MaxIatBySub {
		if !isID(sub) || !isCounter(iat) {
			return false
		}
	}
	for key, pub := range s.MaxPubByChannelName {
		if !isChannelName(key) || !isCounter(pub) {
			return false
		}
	}
	for _, fingerprint := range s.RecentReqs {
		if !isThumbprint(fingerprint) {
			return false
		}
	}
	return true
}

type DatedDocument struct {
	Iat   int64
	Exp   int64
	Grace int64
}

type DocumentState struct {
	Status     Status
	Reason     ExpiredReason
	GraceUntil int64
}

func (s State) clockMark(iat int64) int64 {
	return max(s.MaxIat, s.MaxSeenNow, iat)
}

func EvaluateDocumentState(document DatedDocument, issuer CertificateClaims, revoked bool, state State, now int64) DocumentState {
	issuerGraceUntil := issuer.Exp + issuer.Grace
	graceUntil := min(document.Exp+document.Grace, issuerGraceUntil)
	expired := func(reason ExpiredReason) DocumentState {
		return DocumentState{Status: StatusExpired, Reason: reason, GraceUntil: graceUntil}
	}
	switch {
	case revoked:
		return expired(ReasonIssuerRevoked)
	case state.clockMark(document.Iat) > now+clockRollbackSeconds+clockToleranceSeconds:
		return expired(ReasonClockRollback)
	case now >= issuerGraceUntil:
		return expired(ReasonIssuerExpired)
	case now < document.Exp:
		return DocumentState{Status: StatusValid, GraceUntil: graceUntil}
	case now < graceUntil:
		return DocumentState{Status: StatusGrace, GraceUntil: graceUntil}
	}
	return expired(ReasonDocumentExpired)
}

func (s State) boundTo(req string, iat int64) (State, bool) {
	if req == "" || !slices.Contains(s.RecentReqs, req) {
		return s, false
	}
	bound := s.clone()
	bound.MaxSeenNow = iat
	bound.RecentReqs = slices.DeleteFunc(bound.RecentReqs, func(fingerprint string) bool { return fingerprint == req })
	return bound, true
}

func evaluateBound(document DatedDocument, req string, issuer CertificateClaims, revoked bool, options BundleOptions) (DocumentState, State) {
	if bound, ok := options.State.boundTo(req, document.Iat); ok && !options.Installed {
		status := EvaluateDocumentState(document, issuer, revoked, bound, options.Now)
		if status.Status != StatusExpired {
			return status, bound
		}
	}
	return EvaluateDocumentState(document, issuer, revoked, options.State, options.Now), options.State.clone()
}

func isStale(state State, sub string, iat int64) bool {
	stored, ok := state.MaxIatBySub[sub]
	return ok && iat < stored
}

func (s *State) remember(sub string, iat int64) {
	s.MaxIat = max(s.MaxIat, iat)
	s.MaxSeenNow = max(s.MaxSeenNow, iat)
	s.MaxIatBySub[sub] = max(s.MaxIatBySub[sub], iat)
}

func (s *State) observe(now int64, graceUntil int64) {
	s.MaxSeenNow = max(s.MaxSeenNow, min(now, graceUntil))
}
