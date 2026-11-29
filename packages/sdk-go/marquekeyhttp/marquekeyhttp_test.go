package marquekeyhttp_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"marquekey.com/go"
	"marquekey.com/go/format"
	"marquekey.com/go/marquekeyhttp"
)

const (
	product = "prod_01JB7P9K2A"
	issuer  = "iss_01JB7Q2M4X8Z3D5F6G7H8J9K0M"
	start   = int64(1792310400)
	day     = int64(86400)
)

func newKey(t *testing.T) *format.SeedKey {
	t.Helper()
	seed, _, err := format.GenerateSigningKey()
	if err != nil {
		t.Fatal(err)
	}
	key, err := format.ParseSeed(seed)
	if err != nil {
		t.Fatal(err)
	}
	return key
}

func licensed(t *testing.T, features []string, upgradeURL string) (*marquekey.License, *atomic.Int64) {
	t.Helper()
	clock := &atomic.Int64{}
	clock.Store(start)
	rootKey, issuerKey := newKey(t), newKey(t)
	publicKey, _ := format.EncodePublicKey(format.ModeTest, rootKey.PublicKeyBytes())
	rootKid, _ := format.Thumbprint(rootKey.PublicKeyBytes())
	storage := marquekey.MemoryStorage()
	license, err := marquekey.Load(context.Background(), marquekey.Config{
		Product: product, PublicKeys: []string{publicKey}, Storage: storage, UpgradeURL: upgradeURL,
		Clock: func() time.Time { return time.Unix(clock.Load(), 0) },
	})
	if err != nil {
		t.Fatal(err)
	}
	if features == nil {
		return license, clock
	}
	record, _ := storage.Read(context.Background())
	var saved struct {
		Identity struct {
			Seed string `json:"seed"`
		} `json:"identity"`
	}
	_ = json.Unmarshal([]byte(record.Data), &saved)
	instanceKey, err := format.ParseSeed(saved.Identity.Seed)
	if err != nil {
		t.Fatal(err)
	}
	instance, _ := format.Thumbprint(instanceKey.PublicKeyBytes())
	jwk, _ := format.PublicKeyToJWK(issuerKey.PublicKeyBytes())
	certificate, err := format.SignCertificate(format.CertificateClaims{
		Iss: rootKid, Sub: issuer, Aud: product, Mod: format.ModeTest, Cnf: format.CertificateCnf{JWK: jwk},
		Iat: start, Nbf: start, Exp: start + 400*day, Grace: 30 * day, Cap: []string{format.CapabilityLicenseIssue},
		Features: []string{"*"}, Limits: map[string]int64{}, Mdl: 400 * day, Mac: 10,
	}, rootKey)
	if err != nil {
		t.Fatal(err)
	}
	leaf, err := format.SignLicense(format.LicenseClaims{
		Iss: issuer, Aud: product, Sub: "lic_01JB7R1N8C", Jti: "doc_1", Mod: format.ModeTest, Cnf: format.LicenseCnf{Jkt: instance},
		Iat: start, Nbf: start, Exp: start + 30*day, Grace: 14 * day, Plan: "plan_1", Cus: "cus_1", Features: features,
		Limits: map[string]int64{}, Src: "https://licenses.example.com",
	}, issuerKey)
	if err != nil {
		t.Fatal(err)
	}
	bundle, _ := format.FormatBundle(format.BundleParts{LeafTyp: format.TypLicense, Certificate: certificate, Leaf: leaf})
	if err := license.InstallBundle(bundle); err != nil {
		t.Fatal(err)
	}
	return license, clock
}

func serve(license *marquekey.License) *httptest.ResponseRecorder {
	handler := marquekeyhttp.RequireFeature(license, "sso")(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/admin/sso", nil))
	return recorder
}

func TestRequireFeaturePassesAValidLicense(t *testing.T) {
	license, _ := licensed(t, []string{"sso"}, "")
	if recorder := serve(license); recorder.Code != http.StatusNoContent || recorder.Header().Get(marquekeyhttp.LicenseStateHeader) != "" {
		t.Fatalf("status %d", recorder.Code)
	}
}

func TestRequireFeaturePassesGraceWithTheHeader(t *testing.T) {
	license, clock := licensed(t, []string{"sso"}, "")
	clock.Add(31 * day)
	if recorder := serve(license); recorder.Code != http.StatusNoContent || recorder.Header().Get(marquekeyhttp.LicenseStateHeader) != "grace" {
		t.Fatalf("status %d headers %v", recorder.Code, recorder.Header())
	}
}

func TestRequireFeatureRefusesWith402AndTheUpgradeURL(t *testing.T) {
	cases := map[string]struct {
		features   []string
		upgradeURL string
		advance    int64
		want       map[string]any
	}{
		"missing feature": {[]string{"audit"}, "https://acme.test/upgrade", 0, map[string]any{
			"code": "feature_not_licensed", "feature": "sso", "upgradeUrl": "https://acme.test/upgrade",
			"message": "sso is not included in your plan. Upgrade at https://acme.test/upgrade.",
		}},
		"unlicensed": {nil, "", 0, map[string]any{
			"code": "feature_not_licensed", "feature": "sso", "upgradeUrl": nil, "message": "sso is not included in your plan. Upgrade at.",
		}},
		"expired": {[]string{"sso"}, "", 45 * day, map[string]any{
			"code": "feature_not_licensed", "feature": "sso", "upgradeUrl": nil, "message": "sso is not included in your plan. Upgrade at.",
		}},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			license, clock := licensed(t, tc.features, tc.upgradeURL)
			clock.Add(tc.advance)
			recorder := serve(license)
			var body map[string]any
			_ = json.Unmarshal(recorder.Body.Bytes(), &body)
			if recorder.Code != http.StatusPaymentRequired || len(body) != len(tc.want) {
				t.Fatalf("status %d body %v", recorder.Code, body)
			}
			for key, value := range tc.want {
				if body[key] != value {
					t.Fatalf("%s = %v, want %v", key, body[key], value)
				}
			}
		})
	}
}

func TestRefusalMessageMatchesTheTypeScriptSDK(t *testing.T) {
	raw, err := os.ReadFile("../testdata/messages.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Locale     *string `json:"locale"`
		Feature    string  `json:"feature"`
		VendorName string  `json:"vendorName"`
		UpgradeURL string  `json:"upgradeUrl"`
		Message    string  `json:"message"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	for _, tc := range cases {
		license, _ := licensed(t, []string{"audit"}, tc.UpgradeURL)
		opts := []marquekeyhttp.Option{marquekeyhttp.WithVendorName(tc.VendorName)}
		if tc.Locale != nil {
			opts = append(opts, marquekeyhttp.WithLocale(*tc.Locale))
		}
		handler := marquekeyhttp.RequireFeature(license, tc.Feature, opts...)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/", nil))
		var body map[string]any
		_ = json.Unmarshal(recorder.Body.Bytes(), &body)
		if body["message"] != tc.Message {
			t.Fatalf("locale %v vendor %q: got %q want %q", tc.Locale, tc.VendorName, body["message"], tc.Message)
		}
	}
}

func TestRefusalMessageFollowsTheAcceptLanguageHeader(t *testing.T) {
	license, _ := licensed(t, []string{"audit"}, "https://acme.test/upgrade")
	handler := marquekeyhttp.RequireFeature(license, "sso", marquekeyhttp.WithVendorName("Acme"))(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	request := httptest.NewRequest(http.MethodGet, "/", nil)
	request.Header.Set("Accept-Language", "es-MX,es;q=0.9,en;q=0.8")
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	var body map[string]any
	_ = json.Unmarshal(recorder.Body.Bytes(), &body)
	if want := "sso no está incluido en tu plan de Acme. Mejora tu plan en https://acme.test/upgrade."; body["message"] != want {
		t.Fatalf("got %q", body["message"])
	}
}
