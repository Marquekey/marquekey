package marquekey

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"marquekey.com/go/format"
)

type fuzzServer struct {
	mu          sync.Mutex
	url         string
	publicKey   string
	certificate string
	issuerKey   ed25519.PrivateKey
	now         int64
	refresh     []byte
	jti         int
}

func newFuzzServer(tb testing.TB) *fuzzServer {
	tb.Helper()
	_, rootKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		tb.Fatal(err)
	}
	_, issuerKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		tb.Fatal(err)
	}
	rootPublic := rootKey.Public().(ed25519.PublicKey)
	publicKey, _ := format.EncodePublicKey(format.ModeTest, rootPublic)
	rootKid, _ := format.Thumbprint(rootPublic)
	jwk, _ := format.PublicKeyToJWK(issuerKey.Public().(ed25519.PublicKey))
	certificate, err := format.SignCertificate(format.CertificateClaims{
		Iss: rootKid, Sub: testIssuer, Aud: testProduct, Mod: format.ModeTest, Cnf: format.CertificateCnf{JWK: jwk},
		Iat: testStart - testDay, Nbf: testStart - testDay, Exp: testStart + 400*testDay, Grace: 30 * testDay,
		Cap: []string{format.CapabilityLicenseIssue}, Features: []string{"*"}, Limits: map[string]int64{"seats": 1000},
		Mdl: 400 * testDay, Mac: 10,
	}, rootKey)
	if err != nil {
		tb.Fatal(err)
	}
	s := &fuzzServer{publicKey: publicKey, certificate: certificate, issuerKey: issuerKey, now: testStart}
	server := httptest.NewServer(s)
	s.url = server.URL
	tb.Cleanup(server.Close)
	return s
}

func (s *fuzzServer) clock() time.Time {
	s.mu.Lock()
	defer s.mu.Unlock()
	return time.Unix(s.now, 0)
}

func (s *fuzzServer) sign(instance, req string, iat int64) (string, error) {
	s.jti++
	license, err := format.SignLicense(format.LicenseClaims{
		Iss: testIssuer, Aud: testProduct, Sub: testSub, Jti: "doc_" + strings.Repeat("b", s.jti%40+1), Mod: format.ModeTest,
		Cnf: format.LicenseCnf{Jkt: instance}, Iat: iat, Nbf: iat, Exp: iat + testLife, Grace: testGrace,
		Plan: "plan_01JB7P9Z3D", Cus: "cus_01JB7R0F1Q", Features: []string{"audit"}, Limits: map[string]int64{"seats": 25},
		Src: s.url, Req: req,
	}, s.issuerKey)
	if err != nil {
		return "", err
	}
	return format.FormatBundle(format.BundleParts{LeafTyp: format.TypLicense, Certificate: s.certificate, Leaf: license})
}

func (s *fuzzServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	s.mu.Lock()
	defer s.mu.Unlock()
	route := strings.TrimPrefix(r.URL.Path, instanceTargetAnchor)
	w.Header().Set("Content-Type", "application/json")
	switch route {
	case routeActivate:
		var input struct {
			Request string `json:"request"`
		}
		_ = json.Unmarshal(body, &input)
		verified, err := format.VerifyActivationRequest(input.Request, format.ActivationRequestOptions{Product: testProduct, Mode: format.ModeTest, Channel: format.ChannelNetwork, Now: s.now})
		if err != nil {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		bundle, err := s.sign(verified.JKT, "", s.now)
		if err != nil {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"activationId": "act_01JB7Q2M4X8Z3D5F6G7H8J9K0M", "bundle": bundle,
			"renewAfter": time.Unix(s.now+testDay, 0).UTC().Format(time.RFC3339), "serverTime": time.Unix(s.now, 0).UTC().Format(time.RFC3339),
		})
	case routeRefresh:
		_, _ = w.Write(s.refresh)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

type fuzzFixture struct {
	server   *fuzzServer
	snapshot Stored
	jkt      string
}

func newFuzzFixture(tb testing.TB) *fuzzFixture {
	tb.Helper()
	server := newFuzzServer(tb)
	storage := MemoryStorage()
	license, err := Load(context.Background(), server.config(storage))
	if err != nil {
		tb.Fatal(err)
	}
	defer license.Close()
	if err := license.Activate(context.Background(), testLicenseKey); err != nil {
		tb.Fatal(err)
	}
	stored, err := storage.Read(context.Background())
	if err != nil || stored == nil {
		tb.Fatalf("no stored state after activation: %v", err)
	}
	var saved struct {
		Identity struct {
			X string `json:"x"`
		} `json:"identity"`
	}
	_ = json.Unmarshal([]byte(stored.Data), &saved)
	x, err := base64.RawURLEncoding.DecodeString(saved.Identity.X)
	if err != nil {
		tb.Fatal(err)
	}
	jkt, err := format.Thumbprint(ed25519.PublicKey(x))
	if err != nil {
		tb.Fatal(err)
	}
	return &fuzzFixture{server: server, snapshot: *stored, jkt: jkt}
}

func (s *fuzzServer) config(storage Storage) Config {
	return Config{Product: testProduct, PublicKeys: []string{s.publicKey}, Server: s.url, Storage: storage, Clock: s.clock}
}

func (f *fuzzFixture) load(tb testing.TB) (*License, Storage) {
	tb.Helper()
	storage := MemoryStorage()
	snapshot := f.snapshot
	if err := storage.Write(context.Background(), &snapshot); err != nil {
		tb.Fatal(err)
	}
	license, err := Load(context.Background(), f.server.config(storage))
	if err != nil {
		tb.Fatal(err)
	}
	if license.State() != StateValid {
		tb.Fatalf("the activated fixture loads %s", license.State())
	}
	return license, storage
}

func (f *fuzzFixture) stillLicensed(t *testing.T, license *License, storage Storage, input string) {
	t.Helper()
	if state := license.State(); state != StateValid {
		t.Fatalf("the license went from valid to %s (%s) after %q", state, license.Reason(), input)
	}
	again, err := Load(context.Background(), f.server.config(storage))
	if err != nil {
		t.Fatalf("the next Load fails after %q: %v", input, err)
	}
	defer again.Close()
	if state := again.State(); state != StateValid {
		t.Fatalf("the next Load is %s (%s) after %q", state, again.Reason(), input)
	}
}

var (
	fixtureOnce sync.Once
	fixture     *fuzzFixture
)

type onceTB struct {
	testing.TB
}

func (onceTB) Cleanup(func()) {}

func sharedFixture(t *testing.T) *fuzzFixture {
	fixtureOnce.Do(func() { fixture = newFuzzFixture(onceTB{t}) })
	if fixture == nil {
		t.Fatal("the fuzz fixture did not start")
	}
	return fixture
}

func FuzzInstallBundle(f *testing.F) {
	seedFixture := newFuzzFixture(f)
	for _, seed := range []string{"", "mkb1", "mkb1~~", strings.Repeat("~", 64)} {
		f.Add(seed)
	}
	for _, req := range []string{"", strings.Repeat("A", 43)} {
		if bundle, err := seedFixture.server.sign(seedFixture.jkt, req, testStart+60); err == nil {
			f.Add(bundle)
		}
		if bundle, err := seedFixture.server.sign(strings.Repeat("C", 43), req, testStart+60); err == nil {
			f.Add(bundle)
		}
	}
	f.Fuzz(func(t *testing.T, text string) {
		shared := sharedFixture(t)
		license, storage := shared.load(t)
		defer license.Close()
		started := time.Now()
		err := license.InstallBundle(text)
		if elapsed := time.Since(started); elapsed > 2*time.Second {
			t.Fatalf("hang: %s for %d bytes", elapsed, len(text))
		}
		if err != nil && codeOf(err) == "" {
			t.Fatalf("an error without an SDK code: %v", err)
		}
		shared.stillLicensed(t, license, storage, text)
	})
}

func FuzzCheckInResponse(f *testing.F) {
	seedFixture := newFuzzFixture(f)
	bundle, err := seedFixture.server.sign(seedFixture.jkt, "", testStart+60)
	if err != nil {
		f.Fatal(err)
	}
	for _, seed := range []map[string]any{
		{"serverStatus": "active", "changed": true, "bundle": bundle, "renewAfter": "2026-10-17T00:00:00Z", "serverTime": "2026-10-16T00:00:00Z"},
		{"serverStatus": "suspended", "reason": "payment", "changed": false, "renewAfter": "2026-10-17T00:00:00Z", "serverTime": "2026-10-16T00:00:00Z"},
		{"serverStatus": "active", "changed": false, "renewAfter": "1969-12-31T00:00:00Z", "serverTime": "2026-10-16T00:00:00Z"},
		{"serverStatus": "revoked", "changed": true, "serverEpoch": 3, "renewAfter": "9999-12-31T23:59:59Z", "serverTime": "0001-01-01T00:00:00Z"},
	} {
		data, _ := json.Marshal(seed)
		f.Add(data)
	}
	f.Add([]byte(`{}`))
	f.Fuzz(func(t *testing.T, body []byte) {
		shared := sharedFixture(t)
		shared.server.mu.Lock()
		shared.server.refresh = body
		shared.server.mu.Unlock()
		license, storage := shared.load(t)
		defer license.Close()
		started := time.Now()
		err := license.Refresh(context.Background(), "fuzz")
		if elapsed := time.Since(started); elapsed > 5*time.Second {
			t.Fatalf("hang: %s for %d bytes", elapsed, len(body))
		}
		if err != nil && codeOf(err) == "" {
			t.Fatalf("an error without an SDK code: %v", err)
		}
		if license.ServerStatus() != "" && license.ServerStatus() != serverStatusActive {
			return
		}
		shared.stillLicensed(t, license, storage, string(body))
	})
}

func FuzzOfflineUsageRequest(f *testing.F) {
	f.Add("seats", int64(3), true)
	f.Add("servers", int64(0), false)
	f.Add("Seats", int64(1), true)
	f.Add("", int64(1), false)
	f.Add(strings.Repeat("a", 65), int64(9007199254740991), true)
	f.Fuzz(func(t *testing.T, key string, value int64, refresh bool) {
		shared := sharedFixture(t)
		license, storage := shared.load(t)
		defer license.Close()
		license.ReportUsage(map[LimitKey]int64{key: value})
		kind := "activation"
		if refresh {
			kind = "refresh"
		}
		text, err := license.OfflineRequest(kind)
		if err != nil {
			t.Fatalf("OfflineRequest(%s) with usage %q=%d fails: %v", kind, key, value, err)
		}
		if text == "" {
			t.Fatal("an empty offline request")
		}
		shared.stillLicensed(t, license, storage, key)
	})
}
