package api

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/output"
)

func testClient(t *testing.T, server *httptest.Server, token string) *Client {
	t.Helper()
	client, err := NewClient(server.URL, token, "marquekey/test (test/test)")
	if err != nil {
		t.Fatal(err)
	}
	client.http = server.Client()
	client.http.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	client.Sleep = func(context.Context, time.Duration) error { return nil }
	return client
}

func outputError(t *testing.T, err error) *output.Error {
	t.Helper()
	typed, ok := output.As[*output.Error](err)
	if !ok {
		t.Fatalf("not an output error: %v", err)
	}
	return typed
}

func TestURLsAreReducedToTheirOrigin(t *testing.T) {
	cases := map[string]string{
		"panel.acme.dev":                        "https://panel.acme.dev",
		"https://panel.acme.dev/":               "https://panel.acme.dev",
		"https://panel.acme.dev/apps/app_01J?x": "https://panel.acme.dev",
		"HTTPS://Panel.Acme.dev":                "https://panel.acme.dev",
		"http://localhost:4220/":                "http://localhost:4220",
	}
	for input, want := range cases {
		got, changed, err := NormalizeURL(input)
		if err != nil || got != want {
			t.Errorf("NormalizeURL(%q) = %q, %v", input, got, err)
		}
		if !changed {
			t.Errorf("NormalizeURL(%q) did not say it changed", input)
		}
	}
	if _, changed, _ := NormalizeURL("https://panel.acme.dev"); changed {
		t.Error("an origin was reported as changed")
	}
	if _, _, err := NormalizeURL("ftp://panel.acme.dev"); err == nil {
		t.Error("ftp was accepted")
	}
}

func TestPlainHTTPIsOnlyForLoopback(t *testing.T) {
	for _, origin := range []string{"http://localhost:4220", "http://127.0.0.1:4220", "http://[::1]:4220"} {
		if _, err := NewClient(origin, "", "ua"); err != nil {
			t.Errorf("%s: %v", origin, err)
		}
	}
	_, err := NewClient("http://panel.acme.dev", "mk_sk_test_secret", "ua")
	if outputError(t, err).Code != "tls_untrusted" {
		t.Fatalf("err = %v", err)
	}
}

func TestDebugHidesTokensAndSecretValues(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"token":"mk_cs_abcdef","note":"key mk_sk_test_123456 and mk_cld_zzz","nested":{"password":"hunter2"}}`))
	}))
	defer server.Close()
	client := testClient(t, server, "mk_sk_test_supersecret")
	debug := &bytes.Buffer{}
	client.Debug = debug
	err := client.JSON(context.Background(), http.MethodPost, "/v1/x", map[string]any{"value": "s3cret", "secret": "pt_platform"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	text := debug.String()
	for _, leaked := range []string{"mk_sk_test_supersecret", "mk_cs_abcdef", "mk_sk_test_123456", "mk_cld_zzz", "hunter2", "s3cret", "pt_platform"} {
		if strings.Contains(text, leaked) {
			t.Errorf("debug output has %s:\n%s", leaked, text)
		}
	}
	if !strings.Contains(text, "Authorization: Bearer [hidden]") || !strings.Contains(text, "> POST") {
		t.Errorf("debug output:\n%s", text)
	}
}

func TestDebugHidesOpenAPISecretsOfTheOperation(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":"dex_1","identity":"AGE-SECRET-KEY-resp"}`))
	}))
	defer server.Close()
	client := testClient(t, server, "mk_sk_test_supersecret")
	debug := &bytes.Buffer{}
	client.Debug = debug
	body := map[string]any{"passphrase": "correct horse", "identity": "AGE-SECRET-KEY-req", "label": "visible"}
	if err := client.JSON(context.Background(), http.MethodPost, "/v1/cloud/imports", body, nil); err != nil {
		t.Fatal(err)
	}
	text := debug.String()
	for _, leaked := range []string{"correct horse", "AGE-SECRET-KEY-req", "AGE-SECRET-KEY-resp"} {
		if strings.Contains(text, leaked) {
			t.Errorf("debug output has %s:\n%s", leaked, text)
		}
	}
	if !strings.Contains(text, "visible") {
		t.Errorf("debug output hides non secret fields:\n%s", text)
	}
}

func TestDebugHidesSecretsOfAResponseLargerThanWhatItPrints(t *testing.T) {
	padding := strings.Repeat("x", 100*1024)
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"identity":"AGE-SECRET-KEY-resp","label":"` + padding + `"}`))
	}))
	defer server.Close()
	client := testClient(t, server, "mk_sk_test_supersecret")
	debug := &bytes.Buffer{}
	client.Debug = debug
	if err := client.JSON(context.Background(), http.MethodPost, "/v1/cloud/imports", map[string]any{"label": "visible"}, nil); err != nil {
		t.Fatal(err)
	}
	text := debug.String()
	if strings.Contains(text, "AGE-SECRET-KEY-resp") || len(text) > 70*1024 {
		t.Errorf("debug output of %d bytes leaks the secret or is not cut", len(text))
	}
}

func TestReadsRetryOnceOnRateLimitAndWritesNever(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.Header().Set("Content-Type", "application/problem+json")
		w.Header().Set("Retry-After", "2")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = w.Write([]byte(`{"code":"rate_limited","detail":"slow down","status":429}`))
	}))
	defer server.Close()
	client := testClient(t, server, "mk_sk_test_x")
	err := client.JSON(context.Background(), http.MethodGet, "/v1/apps", nil, nil)
	if typed := outputError(t, err); typed.Code != "rate_limited" || typed.RetryAfter != 2 || typed.ExitCode() != 1 {
		t.Fatalf("err = %#v", typed)
	}
	if calls.Load() != 2 {
		t.Fatalf("a read was sent %d times", calls.Load())
	}
	calls.Store(0)
	_ = client.JSON(context.Background(), http.MethodPost, "/v1/apps", map[string]string{}, nil)
	if calls.Load() != 1 {
		t.Fatalf("a write was sent %d times", calls.Load())
	}
	calls.Store(0)
	_ = client.Call(context.Background(), Request{Method: http.MethodPost, Path: "/v1/plan", Body: map[string]string{}, RetryLimit: true}, nil)
	if calls.Load() != 2 {
		t.Fatalf("a write that allows the retry was sent %d times", calls.Load())
	}
}

func TestARedirectIsNeverFollowedWithTheToken(t *testing.T) {
	var reachedNew atomic.Int32
	newServer := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reachedNew.Add(1)
	}))
	defer newServer.Close()
	old := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, newServer.URL+r.URL.Path, http.StatusPermanentRedirect)
	}))
	defer old.Close()
	client := testClient(t, old, "mk_sk_test_x")
	err := client.JSON(context.Background(), http.MethodGet, "/v1/workspace", nil, nil)
	typed := outputError(t, err)
	if typed.Code != "not_an_instance" || typed.Location != newServer.URL || typed.ExitCode() != 8 {
		t.Fatalf("err = %#v", typed)
	}
	if reachedNew.Load() != 0 {
		t.Fatal("the redirect was followed")
	}
}

func TestProblemsKeepTheirCodePathAndIssues(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/problem+json")
		w.WriteHeader(http.StatusUnprocessableEntity)
		_, _ = w.Write([]byte(`{"code":"iac_invalid","detail":"bad","status":422,"path":"environments.production","issues":[{"path":"x"}]}`))
	}))
	defer server.Close()
	err := testClient(t, server, "mk_sk_test_x").JSON(context.Background(), http.MethodPost, "/v1/x", map[string]string{}, nil)
	typed := outputError(t, err)
	if typed.Code != "iac_invalid" || typed.Path != "environments.production" || len(typed.Issues) != 1 || typed.ExitCode() != 7 {
		t.Fatalf("err = %#v", typed)
	}
}

func TestAPinnedCertificateKeyIsTheOnlyOneAccepted(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{}`))
	}))
	defer server.Close()
	pinned := Fingerprint(server.Certificate())
	client, _ := NewClient(server.URL, "", "ua")
	err := client.JSON(context.Background(), http.MethodGet, "/v1/cli", nil, nil)
	untrusted := outputError(t, err)
	if untrusted.Code != "tls_untrusted" || untrusted.Fingerprint != pinned {
		t.Fatalf("without a pin: %#v", untrusted)
	}
	client, _ = NewClient(server.URL, "", "ua")
	client.Fingerprint = pinned
	if err := client.JSON(context.Background(), http.MethodGet, "/v1/cli", nil, nil); err != nil {
		t.Fatalf("with the right pin: %v", err)
	}
	other := httptest.NewUnstartedServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	other.TLS = &tls.Config{Certificates: []tls.Certificate{selfSigned(t)}}
	other.StartTLS()
	defer other.Close()
	client, _ = NewClient(other.URL, "", "ua")
	client.Fingerprint = pinned
	err = client.JSON(context.Background(), http.MethodGet, "/v1/cli", nil, nil)
	if typed := outputError(t, err); typed.Code != "tls_untrusted" || typed.ExitCode() != 8 {
		t.Fatalf("with another key: %#v", typed)
	}
}

func TestHeadersCarryTheModeAndEnglish(t *testing.T) {
	var got http.Header
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r.Header.Clone()
		_, _ = w.Write([]byte(`{}`))
	}))
	defer server.Close()
	client := testClient(t, server, "mk_cs_x")
	client.Mode = "live"
	_ = client.JSON(context.Background(), http.MethodGet, "/v1/products", nil, nil)
	if got.Get("Marquekey-Mode") != "live" || got.Get("Accept-Language") != "en" || got.Get("Authorization") != "Bearer mk_cs_x" || !strings.HasPrefix(got.Get("User-Agent"), "marquekey/") {
		t.Fatalf("headers = %v", got)
	}
}

func selfSigned(t *testing.T) tls.Certificate {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "127.0.0.1"},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}
}

func TestAProblemCarriesItsDocsAndNextStep(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/problem+json")
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"code":"missing_permission","message":"This key cannot create licenses.","docUrl":"https://docs.marquekey.com/errors/missing_permission","nextStep":"Use a key with the licenses permission."}`))
	}))
	defer server.Close()
	err := testClient(t, server, "mk_sk_test_x").JSON(context.Background(), http.MethodPost, "/v1/x", map[string]string{}, nil)
	typed := outputError(t, err)
	if typed.ExitCode() != 4 || typed.Message != "This key cannot create licenses." || typed.Docs != "https://docs.marquekey.com/errors/missing_permission" || len(typed.Next) != 1 || typed.Next[0].Reason != "Use a key with the licenses permission." {
		t.Fatalf("err = %#v", typed)
	}
	var human bytes.Buffer
	printer := &output.Printer{Stdout: &human, Stderr: &human}
	printer.Fail(typed)
	if !strings.Contains(human.String(), "error: This key cannot create licenses.\nNext: Use a key with the licenses permission.\n") || !strings.Contains(human.String(), "docs: https://docs.marquekey.com/errors/missing_permission") {
		t.Fatalf("human = %q", human.String())
	}
}
