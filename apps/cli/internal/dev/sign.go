package dev

import (
	"encoding/json"
	"errors"
	"regexp"
	"strconv"
	"strings"

	"github.com/marquekey/marquekey/apps/cli/internal/dev/server"
	"github.com/marquekey/marquekey/apps/cli/internal/output"

	"marquekey.com/go/format"
)

const (
	day          = int64(86400)
	MaxLifetime  = 30 * day
	maxLimit     = int64(1)<<53 - 1
	StateValid   = "valid"
	StateGrace   = "grace"
	StateExpired = "expired"
	StateRevoked = "revoked"
	LocalServer  = "http://127.0.0.1:4242"
	LicenseID    = "lic_dev"
)

var (
	durationPattern = regexp.MustCompile(`^([0-9]{1,9})([smhd])$`)
	instancePattern = regexp.MustCompile(`^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$`)
	unitSeconds     = map[string]int64{"s": 1, "m": 60, "h": 3600, "d": day}
	terms           = []string{format.TermSubscription, format.TermPerpetual, format.TermTrial, format.TermFixed}
)

type Options struct {
	Product  string
	Plan     string
	Features []string
	Limits   []string
	Meta     string
	Expires  string
	Grace    string
	Term     string
	State    string
	Instance string
	Source   string
}

type Signed struct {
	Bundle       string           `json:"bundle"`
	Product      string           `json:"product"`
	Instance     string           `json:"instance"`
	State        string           `json:"state"`
	Plan         string           `json:"plan"`
	Features     []string         `json:"features"`
	Limits       map[string]int64 `json:"limits"`
	IssuedAt     int64            `json:"issuedAt"`
	ExpiresAt    int64            `json:"expiresAt"`
	GraceUntil   int64            `json:"graceUntil"`
	DevPublicKey string           `json:"devPublicKey"`
	RootCreated  bool             `json:"rootCreated"`
}

func invalidFlag(flag string, format string, args ...any) *output.Error {
	failure := output.Fail("invalid_flag", format, args...)
	failure.Path = flag
	return failure
}

func parseDuration(flag string, text string) (int64, error) {
	match := durationPattern.FindStringSubmatch(text)
	if match == nil {
		return 0, invalidFlag(flag, "%s must be a number followed by s, m, h or d, like 7d", flag)
	}
	value, _ := strconv.ParseInt(match[1], 10, 64)
	return value * unitSeconds[match[2]], nil
}

func parseLimits(entries []string) (map[string]int64, error) {
	limits := map[string]int64{}
	for _, entry := range entries {
		key, text, found := strings.Cut(entry, "=")
		value, err := strconv.ParseInt(text, 10, 64)
		if !found || key == "" || err != nil || value < 0 || value > maxLimit {
			return nil, invalidFlag("--limit", "--limit must be key=value with a whole number from 0 to %d, got %q", maxLimit, entry)
		}
		limits[key] = value
	}
	return limits, nil
}

func parseTerm(kind string) (*format.Term, error) {
	switch kind {
	case format.TermSubscription:
		return &format.Term{Kind: kind, Interval: "P1M"}, nil
	case format.TermPerpetual, format.TermTrial, format.TermFixed:
		return &format.Term{Kind: kind}, nil
	}
	return nil, invalidFlag("--term", "--term must be one of %s", strings.Join(terms, ", "))
}

func parseMeta(text string) (json.RawMessage, error) {
	if text == "" {
		return nil, nil
	}
	if !json.Valid([]byte(text)) || !strings.HasPrefix(strings.TrimSpace(text), "{") {
		return nil, invalidFlag("--meta", "--meta must be a JSON object")
	}
	return json.RawMessage(text), nil
}

type window struct {
	iat   int64
	exp   int64
	grace int64
}

func timeline(state string, life int64, grace int64, now int64) (window, error) {
	switch state {
	case StateValid:
		return window{iat: now, exp: now + life, grace: grace}, nil
	case StateGrace:
		if grace < 2 {
			return window{}, invalidFlag("--grace", "--state grace needs a --grace of at least 2s")
		}
		exp := now - grace/2
		return window{iat: exp - life, exp: exp, grace: grace}, nil
	case StateExpired:
		exp := now - grace - 3600
		return window{iat: exp - life, exp: exp, grace: grace}, nil
	case StateRevoked:
		return window{}, invalidFlag("--state", "--state revoked only applies to the local server: dev sign cannot revoke a document")
	}
	return window{}, invalidFlag("--state", "--state must be valid, grace or expired; revoked only applies to the local server")
}

type license struct {
	life   int64
	grace  int64
	limits map[string]int64
	term   *format.Term
	meta   json.RawMessage
}

func parseLicense(options Options) (license, error) {
	life, err := parseDuration("--expires", options.Expires)
	if err != nil {
		return license{}, err
	}
	if life <= 0 || life > MaxLifetime {
		return license{}, invalidFlag("--expires", "--expires must be more than 0 and at most 30d: development documents last 30 days at most")
	}
	grace, err := parseDuration("--grace", options.Grace)
	if err != nil {
		return license{}, err
	}
	limits, err := parseLimits(options.Limits)
	if err != nil {
		return license{}, err
	}
	term, err := parseTerm(options.Term)
	if err != nil {
		return license{}, err
	}
	meta, err := parseMeta(options.Meta)
	if err != nil {
		return license{}, err
	}
	if _, err := timeline(options.State, life, grace, 0); err != nil {
		return license{}, err
	}
	return license{life: life, grace: grace, limits: limits, term: term, meta: meta}, nil
}

func (r *Root) Sign(options Options, now int64) (*Signed, error) {
	if !instancePattern.MatchString(options.Instance) {
		return nil, invalidFlag("--instance", "--instance must be an instance id: the 43-character jkt of the instance key")
	}
	parsed, err := parseLicense(options)
	if err != nil {
		return nil, err
	}
	dates, err := timeline(options.State, parsed.life, parsed.grace, now)
	if err != nil {
		return nil, err
	}
	certificate, err := r.certificate(options.Product, now)
	if err != nil {
		return nil, invalidDocument(err)
	}
	features := options.Features
	if features == nil {
		features = []string{}
	}
	source := options.Source
	if source == "" {
		source = LocalServer
	}
	signed, err := format.SignLicense(format.LicenseClaims{
		Iss: r.issuerID, Aud: options.Product, Sub: LicenseID, Jti: server.RandomID("doc"), Mod: format.ModeDev,
		Cnf: format.LicenseCnf{Jkt: options.Instance}, Iat: dates.iat, Nbf: dates.iat, Exp: dates.exp, Grace: dates.grace,
		Plan: options.Plan, Cus: "cus_dev", Features: features, Limits: parsed.limits, Term: parsed.term, Src: source, Meta: parsed.meta,
	}, r.issuerKey)
	if err != nil {
		return nil, invalidDocument(err)
	}
	bundle, err := format.FormatBundle(format.BundleParts{LeafTyp: format.TypLicense, Certificate: certificate, Leaf: signed})
	if err != nil {
		return nil, invalidDocument(err)
	}
	return &Signed{
		Bundle: bundle, Product: options.Product, Instance: options.Instance, State: options.State, Plan: options.Plan,
		Features: features, Limits: parsed.limits, IssuedAt: dates.iat, ExpiresAt: dates.exp, GraceUntil: min(dates.exp+dates.grace, now+certificateLifetime+certificateGrace),
		DevPublicKey: r.PublicKey, RootCreated: r.Created,
	}, nil
}

func invalidDocument(err error) error {
	var formatErr *format.Error
	if !errors.As(err, &formatErr) {
		return output.Internal(err)
	}
	return output.Fail("invalid_flag", "the license cannot be signed (%s): check --product, --plan, --features, --limit, --meta and --instance", formatErr.Code)
}
