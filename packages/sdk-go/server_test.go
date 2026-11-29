package marquekey

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"marquekey.com/go/format"
)

const (
	testProduct    = "prod_01JB7P9K2A"
	testLicenseKey = "mk_lic_test_correct-horse-battery-staple"
	testSub        = "lic_01JB7R1N8C"
	testIssuer     = "iss_01JB7Q2M4X8Z3D5F6G7H8J9K0M"
	testStart      = int64(1792310400)
	testDay        = int64(86400)
	testLife       = 30 * testDay
	testGrace      = 14 * testDay
)

type testClock struct {
	seconds atomic.Int64
}

func (c *testClock) now() time.Time {
	return time.Unix(c.seconds.Load(), 0)
}

func (c *testClock) advance(seconds int64) {
	c.seconds.Add(seconds)
}

type testActivation struct {
	jwk   format.JWK
	epoch int64
}

type testServer struct {
	t           *testing.T
	clock       *testClock
	publicKey   string
	rootKid     string
	certificate string
	issuerKey   *format.SeedKey
	rootKey     *format.SeedKey
	revocation  string
	meta        string
	refreshDown bool
	http        *httptest.Server
	url         string
	mu          sync.Mutex
	activations map[string]*testActivation
	calls       map[string]int
	bodies      map[string][]string
	down        bool
	changed     bool
	renewAfter  int64
	jti         int
	links       string
	branding    string
	trialOffer  string
	trials      map[string]string
	requests    map[string]string
	codes       map[string]string
	releases    []*testRelease
	downloadURL string
}

func newSeedKey() (*format.SeedKey, error) {
	seed, _, err := format.GenerateSigningKey()
	if err != nil {
		return nil, err
	}
	return format.ParseSeed(seed)
}

func newKey(t *testing.T) *format.SeedKey {
	t.Helper()
	key, err := newSeedKey()
	if err != nil {
		t.Fatal(err)
	}
	return key
}

func newTestServer(t *testing.T) *testServer {
	t.Helper()
	clock := &testClock{}
	clock.seconds.Store(testStart)
	rootKey, issuerKey := newKey(t), newKey(t)
	rootPublic := rootKey.PublicKeyBytes()
	publicKey, _ := format.EncodePublicKey(format.ModeTest, rootPublic)
	rootKid, _ := format.Thumbprint(rootPublic)
	jwk, _ := format.PublicKeyToJWK(issuerKey.PublicKeyBytes())
	certificate, err := format.SignCertificate(format.CertificateClaims{
		Iss: rootKid, Sub: testIssuer, Aud: testProduct, Mod: format.ModeTest, Cnf: format.CertificateCnf{JWK: jwk},
		Iat: testStart - testDay, Nbf: testStart - testDay, Exp: testStart + 400*testDay, Grace: 30 * testDay,
		Cap: []string{format.CapabilityLicenseIssue, format.CapabilityArtifactSign}, Features: []string{"*"}, Limits: map[string]int64{"seats": 1000},
		Mdl: 400 * testDay, Mac: 10,
	}, rootKey)
	if err != nil {
		t.Fatal(err)
	}
	s := &testServer{
		t: t, clock: clock, publicKey: publicKey, rootKid: rootKid, certificate: certificate, issuerKey: issuerKey, rootKey: rootKey, meta: `{"regions":["us","eu"]}`,
		activations: map[string]*testActivation{}, calls: map[string]int{}, bodies: map[string][]string{}, renewAfter: testDay,
		trials: map[string]string{}, requests: map[string]string{}, codes: map[string]string{},
	}
	s.http = httptest.NewServer(s)
	s.url = s.http.URL
	t.Cleanup(s.http.Close)
	return s
}

func (s *testServer) count(route string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.calls[route]
}

func (s *testServer) acceptEpoch(epoch int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, activation := range s.activations {
		activation.epoch = epoch
	}
}

func (s *testServer) setDown(down bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.down = down
}

func (s *testServer) sign(instance string, req string) string {
	s.jti++
	now := s.clock.now().Unix()
	license, err := format.SignLicense(format.LicenseClaims{
		Iss: testIssuer, Aud: testProduct, Sub: testSub, Jti: "doc_" + strings.Repeat("a", s.jti), Mod: format.ModeTest,
		Cnf: format.LicenseCnf{Jkt: instance}, Iat: now, Nbf: now - testDay, Exp: now + testLife, Grace: testGrace,
		Plan: "plan_01JB7P9Z3D", Cus: "cus_01JB7R0F1Q", Features: []string{"audit", "sso"}, Limits: map[string]int64{"seats": 25},
		Term: &format.Term{Kind: format.TermSubscription, Interval: "P1M"}, Src: s.url, Meta: []byte(s.meta), Req: req,
	}, s.issuerKey)
	if err != nil {
		s.t.Fatal(err)
	}
	bundle, err := format.FormatBundle(format.BundleParts{LeafTyp: format.TypLicense, Certificate: s.certificate, Leaf: license})
	if err != nil {
		s.t.Fatal(err)
	}
	return bundle
}

func (s *testServer) timestamps(now int64) map[string]any {
	return map[string]any{
		"renewAfter": time.Unix(now+s.renewAfter, 0).UTC().Format(time.RFC3339),
		"serverTime": time.Unix(now, 0).UTC().Format(time.RFC3339),
	}
}

func problemReply(w http.ResponseWriter, code string, status int) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"code": code, "message": code, "nextStep": code, "docUrl": docURLBase + code})
}

func (s *testServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	route := strings.TrimPrefix(r.URL.Path, instanceTargetAnchor)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.calls[route]++
	s.bodies[route] = append(s.bodies[route], string(body))
	if s.down {
		problemReply(w, "service_unavailable", http.StatusServiceUnavailable)
		return
	}
	now := s.clock.now().Unix()
	var answer map[string]any
	if strings.HasPrefix(route, "/signed-files/") {
		s.serveFile(w, strings.TrimPrefix(route, "/signed-files/"))
		return
	}
	if strings.HasPrefix(route, publicProductsPath) && strings.HasSuffix(route, "/trial") {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(s.trialOffer))
		return
	}
	if strings.HasPrefix(route, publicProductsPath) && strings.HasSuffix(route, "/branding") {
		if s.branding == "" {
			problemReply(w, "not_found", http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(s.branding))
		return
	}
	switch route {
	case publicLinksPath:
		if s.links == "" {
			problemReply(w, "not_found", http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(s.links))
		return
	case "revocations":
		w.WriteHeader(http.StatusNoContent)
		return
	case routeActivate:
		answer = s.activate(w, body, now)
	case routeRedeemCode:
		answer = s.redeem(w, body, now)
	case routeTrialClaim:
		answer = s.claim(w, body, now)
	case routeTrialRequests:
		s.keepTrialRequest(w, body, now)
		return
	default:
		answer = s.signed(w, r, route, body, now)
	}
	if answer != nil {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(answer)
	}
}

func (s *testServer) activate(w http.ResponseWriter, body []byte, now int64) map[string]any {
	var input struct {
		Request string `json:"request"`
	}
	_ = json.Unmarshal(body, &input)
	verified, err := format.VerifyActivationRequest(input.Request, format.ActivationRequestOptions{Product: testProduct, Mode: format.ModeTest, Channel: format.ChannelNetwork, Now: now})
	expected, _ := format.LicenseKeyHash(testLicenseKey)
	if err != nil || verified.Claims.Lkh != expected {
		problemReply(w, "invalid_license_key", http.StatusUnauthorized)
		return nil
	}
	s.activations[verified.JKT] = &testActivation{jwk: verified.Claims.JWK, epoch: verified.Claims.Epoch}
	answer := s.timestamps(now)
	answer["activationId"], answer["bundle"] = "act_01JB7Q2M4X8Z3D5F6G7H8J9K0M", s.sign(verified.JKT, verified.Fingerprint)
	return answer
}

func (s *testServer) signed(w http.ResponseWriter, r *http.Request, route string, body []byte, now int64) map[string]any {
	activation := s.activations[r.Header.Get(format.HeaderInstanceKey)]
	if activation == nil {
		problemReply(w, string(codeActivationNotFound), http.StatusNotFound)
		return nil
	}
	verified, err := format.VerifyInstanceRequest(format.VerifyInstanceRequestInput{
		Method: r.Method, URL: s.url + r.URL.RequestURI(), Body: body, Headers: r.Header, JWK: activation.jwk, Now: now,
	})
	if err != nil {
		problemReply(w, "invalid_signature", http.StatusUnauthorized)
		return nil
	}
	if route == routeLatestArtifact {
		s.latest(w, r)
		return nil
	}
	if strings.HasPrefix(route, artifactsRoute) {
		fileID := strings.TrimSuffix(strings.TrimPrefix(route, artifactsRoute), downloadSuffix)
		link := s.url + "/signed-files/" + fileID
		if s.downloadURL != "" {
			link = s.downloadURL
		}
		return map[string]any{"url": link, "expiresAt": time.Unix(now+300, 0).UTC().Format(time.RFC3339)}
	}
	if route == routeDeactivate {
		delete(s.activations, verified.JKT)
		return map[string]any{"deactivatedAt": time.Unix(now, 0).UTC().Format(time.RFC3339)}
	}
	if route == routeRefresh && s.refreshDown {
		problemReply(w, "service_unavailable", http.StatusServiceUnavailable)
		return nil
	}
	answer := s.timestamps(now)
	answer["serverStatus"], answer["changed"] = serverStatusActive, s.changed
	if verified.Epoch > activation.epoch {
		answer["reason"], answer["changed"] = serverReasonEpochConflict, false
		return answer
	}
	if s.revocation != "" {
		answer["revocation"] = s.revocation
	}
	if route == routeRefresh {
		answer["bundle"], answer["changed"] = s.sign(verified.JKT, verified.Fingerprint), true
		s.changed = false
	}
	return answer
}

func (s *testServer) config(storage Storage) Config {
	return Config{Product: testProduct, PublicKeys: []string{s.publicKey}, Server: s.url, Storage: storage, Clock: s.clock.now}
}

func (s *testServer) activated(t *testing.T, cfg Config) *License {
	t.Helper()
	license, err := Load(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(license.Close)
	if err := license.Activate(context.Background(), testLicenseKey); err != nil {
		t.Fatal(err)
	}
	return license
}

func codeOf(err error) ErrorCode {
	var failure *Error
	if errors.As(err, &failure) {
		return failure.Code
	}
	return ""
}

func (s *testServer) setLinks(links string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.links = links
}

func (s *testServer) setBranding(branding string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.branding = branding
}

func (s *testServer) revokeIssuer(t *testing.T) {
	t.Helper()
	list, err := format.SignRevocation(format.RevocationClaims{
		Iss: s.rootKid, Aud: testProduct, Mod: format.ModeTest, Iat: s.clock.now().Unix(), Seq: 2,
		Revoked: []format.RevokedIssuer{{Kid: testIssuer, At: s.clock.now().Unix()}},
	}, s.rootKey)
	if err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.revocation = list
}
