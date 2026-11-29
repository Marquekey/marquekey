package format

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"strconv"
	"strings"
	"testing"
)

const (
	testProduct = "prod_go"
	testNow     = int64(1792310400)
	testIssuer  = "iss_01JB7Q2M4X8Z3D5F6G7H8J9K0M"
	testRelease = "art_01JC0A2B3C4D5E6F7G8H9J0K1M"
)

type testChain struct {
	root        string
	rootKid     string
	certificate string
	issuerKey   *SeedKey
}

func newTestChain(t *testing.T, mode Mode, capability string) testChain {
	t.Helper()
	rootKey, issuerKey := testKey("root-"+string(mode)), testKey("issuer")
	root, _ := EncodePublicKey(mode, publicOf(rootKey))
	rootKid, _ := Thumbprint(publicOf(rootKey))
	jwk, _ := PublicKeyToJWK(publicOf(issuerKey))
	certificate, err := SignCertificate(CertificateClaims{
		Iss: rootKid, Sub: testIssuer, Aud: testProduct, Mod: mode, Cnf: CertificateCnf{JWK: jwk},
		Iat: testNow - 86400, Nbf: testNow - 86400, Exp: testNow + 400*86400, Grace: 30 * 86400,
		Cap: []string{capability}, Features: []string{"audit", "sso"}, Limits: map[string]int64{"seats": 100},
		Mdl: 400 * 86400, Mac: 10,
	}, rootKey)
	if err != nil {
		t.Fatal(err)
	}
	return testChain{root: root, rootKid: rootKid, certificate: certificate, issuerKey: issuerKey}
}

func testInstanceKid() string {
	kid, _ := Thumbprint(publicOf(testKey("instance")))
	return kid
}

func testLicense(mode Mode) LicenseClaims {
	cte := testNow + 300*86400
	return LicenseClaims{
		Iss: testIssuer, Aud: testProduct, Sub: "lic_1", Jti: "doc_1", Mod: mode,
		Cnf: LicenseCnf{Jkt: testInstanceKid()},
		Iat: testNow, Nbf: testNow - 300, Exp: testNow + 30*86400, Grace: 7 * 86400, Cte: &cte,
		Plan: "plan_1", Cus: "cus_1", Features: []string{"sso"}, Limits: map[string]int64{"seats": 5},
		Term: &Term{Kind: TermSubscription, Interval: "P1M"}, Src: "https://licenses.example.com",
		Meta: []byte(`{"tier":{"name":"gold"}}`), Msv: 1,
	}
}

func TestSignedLicenseBundleVerifies(t *testing.T) {
	chain := newTestChain(t, ModeLive, CapabilityLicenseIssue)
	license, err := SignLicense(testLicense(ModeLive), chain.issuerKey)
	if err != nil {
		t.Fatal(err)
	}
	revocation, err := SignRevocation(RevocationClaims{Iss: chain.rootKid, Aud: testProduct, Mod: ModeLive, Iat: testNow, Seq: 2, Revoked: []RevokedIssuer{{Kid: "iss_01JB7Q2M4X8Z3D5F6G7H8J9K0N", At: testNow}}}, testKey("root-live"))
	if err != nil {
		t.Fatal(err)
	}
	bundle, err := FormatBundle(BundleParts{LeafTyp: TypLicense, Certificate: chain.certificate, Leaf: license, Revocation: revocation})
	if err != nil {
		t.Fatal(err)
	}
	result, err := VerifyBundle("\n "+bundle+"\r\n", BundleOptions{Product: testProduct, Roots: []string{chain.root}, Instance: testInstanceKid(), Now: testNow})
	if err != nil {
		t.Fatal(err)
	}
	if result.Status != StatusValid || result.License.Term.Interval != "P1M" || string(result.License.Meta) != `{"tier":{"name":"gold"}}` {
		t.Fatalf("result %+v", result)
	}
	if result.State.MaxIatBySub["lic_1"] != testNow || result.State.Revocations[chain.rootKid].Seq != 2 {
		t.Fatalf("state %+v", result.State)
	}
	result, err = VerifyBundle(bundle, BundleOptions{Product: testProduct, Roots: []string{chain.root}, Now: testNow, RevokedIssuers: []string{testIssuer}})
	if err != nil || result.Reason != ReasonIssuerRevoked || len(result.Features) != 0 || result.State.MaxIat != 0 {
		t.Fatalf("revoked: %+v %v", result, err)
	}
	if _, err := VerifyBundle(bundle, BundleOptions{Product: "prod_other", Roots: []string{chain.root}, Now: testNow}); codeOf(err) != ErrWrongAudience {
		t.Fatalf("other product: %v", err)
	}
	if _, err := VerifyArtifactManifestBundle(bundle, BundleOptions{Product: testProduct, Roots: []string{chain.root}, Now: testNow}); codeOf(err) != ErrTypMismatch {
		t.Fatalf("license as manifest: %v", err)
	}
}

func TestSigningRejectsInvalidLicenses(t *testing.T) {
	chain := newTestChain(t, ModeLive, CapabilityLicenseIssue)
	bad := testLicense(ModeLive)
	bad.Src = "http://example.com"
	if _, err := SignLicense(bad, chain.issuerKey); codeOf(err) != ErrInvalidSrc {
		t.Fatalf("src: %v", err)
	}
	bad = testLicense(ModeLive)
	bad.Meta = []byte(`{"a":{"b":{"c":1}}}`)
	if _, err := SignLicense(bad, chain.issuerKey); codeOf(err) != ErrTooLarge {
		t.Fatalf("meta: %v", err)
	}
	bad = testLicense(ModeLive)
	bad.Features = []string{"*"}
	if _, err := SignLicense(bad, chain.issuerKey); codeOf(err) != ErrMalformed {
		t.Fatalf("star: %v", err)
	}
}

func TestSignedManifestBundleVerifiesAndTracksPub(t *testing.T) {
	chain := newTestChain(t, ModeTest, CapabilityArtifactSign)
	manifest, err := SignArtifactManifest(ArtifactManifestClaims{
		Iss: testIssuer, Aud: testProduct, Mod: ModeTest, Sub: testRelease, Name: "cli", Iat: testNow, Exp: testNow + 86400,
		Version: "2.4.0", Channel: "stable", Pub: testNow - 60, Files: []ArtifactFile{{Path: "bin/acme", Size: 10, SHA256: strings.Repeat("a", 64)}},
	}, chain.issuerKey)
	if err != nil {
		t.Fatal(err)
	}
	bundle, _ := FormatBundle(BundleParts{LeafTyp: TypArtifactManifest, Certificate: chain.certificate, Leaf: manifest})
	result, err := VerifyArtifactManifestBundle(bundle, BundleOptions{Product: testProduct, Roots: []string{chain.root}, Now: testNow, State: State{MaxPubByChannelName: map[string]int64{"beta/cli": 1}}})
	if err != nil || result.Status != StatusValid || result.GraceUntil != testNow+86400 {
		t.Fatalf("%+v %v", result, err)
	}
	if result.State.MaxPubByChannelName["stable/cli"] != testNow-60 || result.State.MaxPubByChannelName["beta/cli"] != 1 {
		t.Fatalf("state %+v", result.State)
	}
	stale := State{MaxPubByChannelName: map[string]int64{"stable/cli": testNow}}
	if _, err := VerifyArtifactManifestBundle(bundle, BundleOptions{Product: testProduct, Roots: []string{chain.root}, Now: testNow, State: stale}); codeOf(err) != ErrStaleDocument {
		t.Fatalf("stale: %v", err)
	}
	if _, err := SignArtifactManifest(ArtifactManifestClaims{Iss: testIssuer, Aud: testProduct, Mod: ModeTest, Sub: "rel_1", Name: "cli", Iat: testNow, Exp: testNow, Version: "1", Channel: "stable"}, chain.issuerKey); codeOf(err) != ErrMalformed {
		t.Fatalf("release id: %v", err)
	}
}

func TestRevocationListVerification(t *testing.T) {
	chain := newTestChain(t, ModeLive, CapabilityLicenseIssue)
	list, _ := SignRevocation(RevocationClaims{Iss: chain.rootKid, Aud: testProduct, Mod: ModeLive, Iat: testNow, Seq: 1, Revoked: []RevokedIssuer{{Kid: testIssuer, At: testNow}}}, testKey("root-live"))
	result, err := VerifyRevocationList(list, RevocationListOptions{Product: testProduct, Roots: []string{chain.root}, Mod: ModeLive})
	if err != nil || len(result.Revoked) != 1 || len(result.Warnings) != 0 {
		t.Fatalf("%+v %v", result, err)
	}
	result, err = VerifyRevocationList(list, RevocationListOptions{Product: "prod_other", Roots: []string{chain.root}, Mod: ModeLive})
	if err != nil || len(result.Revoked) != 0 || len(result.Warnings) != 1 {
		t.Fatalf("other product: %+v %v", result, err)
	}
	if _, err := VerifyRevocationList(list, RevocationListOptions{Product: testProduct, Roots: []string{chain.root}, Mod: "prod"}); codeOf(err) != ErrInvalidConfig {
		t.Fatalf("mode: %v", err)
	}
}

func TestRequestsRoundTrip(t *testing.T) {
	key := testKey("instance")
	base := CreateRequestInput{Key: key, Product: testProduct, Now: testNow}
	activation, err := CreateActivationRequest(CreateActivationRequestInput{CreateRequestInput: base, Mode: ModeLive, Credential: LicenseCredential{ActivationCode: "abcd-efgh"}, Epoch: 2, Takeover: true, InstanceReport: InstanceReport{Labels: map[string]string{"region": "eu"}}})
	if err != nil {
		t.Fatal(err)
	}
	verified, err := VerifyActivationRequest(activation.Token, ActivationRequestOptions{Product: testProduct, Mode: ModeLive, Channel: ChannelNetwork, Now: testNow + 60, Activation: &ActivationState{Epoch: 1, LastIat: testNow - 1}})
	if err != nil || verified.Fingerprint != activation.Fingerprint || verified.Claims.Labels["region"] != "eu" {
		t.Fatalf("activation: %+v %v", verified, err)
	}
	wantAlc, _ := ActivationCodeHash("ABCDEFGH")
	if verified.Claims.Alc != wantAlc {
		t.Fatal("alc normalization")
	}
	if _, err := VerifyActivationRequest(activation.Token, ActivationRequestOptions{Product: testProduct, Mode: ModeLive, Channel: ChannelNetwork, Now: testNow, SeenHashes: []string{activation.Fingerprint}}); codeOf(err) != ErrReplayedRequest {
		t.Fatalf("replay: %v", err)
	}
	if _, err := VerifyActivationRequest(activation.Token, ActivationRequestOptions{Product: testProduct, Mode: ModeLive, Channel: ChannelNetwork, Now: testNow + 600}); codeOf(err) != ErrExpiredRequest {
		t.Fatalf("expired: %v", err)
	}
	if _, err := VerifyActivationRequest(activation.Token, ActivationRequestOptions{Product: testProduct, Mode: ModeLive, Channel: "carrier", Now: testNow}); codeOf(err) != ErrInvalidConfig {
		t.Fatalf("channel: %v", err)
	}
	if _, err := VerifyActivationRequest(activation.Token, ActivationRequestOptions{Product: testProduct, Mode: ModeLive, Channel: ChannelFile, Now: testNow, Activation: &ActivationState{Epoch: 2, LastIat: testNow - 1}}); codeOf(err) != ErrEpochConflict {
		t.Fatalf("epoch: %v", err)
	}
	refresh, _ := CreateRefreshRequest(CreateRefreshRequestInput{CreateRequestInput: base, Sub: "lic_1", Epoch: 1})
	if _, err := VerifyRefreshRequest(refresh.Token, RefreshRequestOptions{Product: testProduct, Channel: ChannelFile, Now: testNow, Activation: &ActivationState{Epoch: 1, LastIat: testNow}}); err != nil {
		t.Fatalf("refresh: %v", err)
	}
	deactivation, _ := CreateDeactivationRequest(CreateDeactivationRequestInput{CreateRequestInput: base, Sub: "lic_1", Epoch: 1})
	if _, err := VerifyDeactivationRequest(deactivation.Token, DeactivationRequestOptions{Product: testProduct, Channel: ChannelNetwork, Now: testNow}); err != nil {
		t.Fatalf("deactivation: %v", err)
	}
	trial, _ := CreateTrialRequest(CreateTrialRequestInput{CreateRequestInput: base, Epoch: 0, ReturnURL: "https://store.example.com/trial", Email: "a.b@example.com"})
	if _, err := VerifyTrialRequest(trial.Token, TrialRequestOptions{Product: testProduct, Now: testNow + 3599}); err != nil {
		t.Fatalf("trial: %v", err)
	}
	claim, err := CreateTrialClaim(CreateRequestInput{Key: key, Product: testProduct, Now: testNow, Nonce: trial.Nonce})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := VerifyTrialClaim(claim.Token, TrialClaimOptions{Product: testProduct, Now: testNow}); err != nil {
		t.Fatalf("claim: %v", err)
	}
	issuer, _ := CreateIssuerRequest(CreateIssuerRequestInput{CreateRequestInput: CreateRequestInput{Key: testKey("issuer"), Product: testProduct, Now: testNow}, Mode: ModeTest, Want: IssuerRequestWant{Cap: []string{CapabilityLicenseIssue}, Features: []string{"*"}, Mdl: 86400, Mac: 1}})
	if _, err := VerifyIssuerRequest(issuer.Token, IssuerRequestOptions{Product: testProduct, Mode: ModeLive, Now: testNow}); codeOf(err) != ErrModeMismatch {
		t.Fatalf("issuer mode: %v", err)
	}
	if _, err := VerifyIssuerRequest(issuer.Token, IssuerRequestOptions{Product: testProduct, Mode: ModeTest, Now: testNow + 604799}); err != nil {
		t.Fatalf("issuer: %v", err)
	}
}

func TestActivationRequestFromAStoredKeyHash(t *testing.T) {
	lkh, _ := LicenseKeyHash("mk_lic_123 456")
	base := CreateRequestInput{Key: testKey("instance"), Product: testProduct, Now: testNow}
	created, err := CreateActivationRequest(CreateActivationRequestInput{CreateRequestInput: base, Mode: ModeLive, Credential: LicenseCredential{LicenseKeyHash: lkh}, Epoch: 1})
	if err != nil {
		t.Fatal(err)
	}
	verified, err := VerifyActivationRequest(created.Token, ActivationRequestOptions{Product: testProduct, Mode: ModeLive, Channel: ChannelNetwork, Now: testNow})
	if err != nil || verified.Claims.Lkh != lkh || verified.Claims.Alc != "" {
		t.Fatalf("lkh credential: %+v %v", verified.Claims, err)
	}
	if _, err := CreateActivationRequest(CreateActivationRequestInput{CreateRequestInput: base, Mode: ModeLive, Credential: LicenseCredential{LicenseKeyHash: "not-a-hash"}, Epoch: 1}); codeOf(err) != ErrMalformed {
		t.Fatalf("malformed lkh: %v", err)
	}
}

func TestInstanceRequestSignature(t *testing.T) {
	key := testKey("instance")
	jwk, _ := PublicKeyToJWK(publicOf(key))
	headers, err := SignInstanceRequest(SignInstanceRequestInput{Method: "post", URL: "https://api.example.com/base/v1/instance/heartbeat?b=2&a=1", Body: []byte(`{"usage":{}}`), License: "lic_1", Epoch: 3, Key: key, Now: testNow})
	if err != nil {
		t.Fatal(err)
	}
	received := map[string][]string{}
	for name, value := range headers {
		received[strings.ToLower(name)] = []string{value}
	}
	input := VerifyInstanceRequestInput{Method: "POST", URL: "/v1/instance/heartbeat?b=2&a=1", Body: []byte(`{"usage":{}}`), Headers: received, JWK: jwk, Now: testNow + 300}
	verified, err := VerifyInstanceRequest(input)
	if err != nil || verified.Epoch != 3 || verified.License != "lic_1" {
		t.Fatalf("verify: %+v %v", verified, err)
	}
	input.Now = testNow + 301
	var skew *Error
	if _, err := VerifyInstanceRequest(input); codeOf(err) != ErrClockSkew || !asError(err, &skew) || skew.Timestamp != testNow {
		t.Fatalf("skew: %v", err)
	}
	input.Now, input.Body = testNow, []byte("{}")
	if _, err := VerifyInstanceRequest(input); codeOf(err) != ErrBadSignature {
		t.Fatalf("body: %v", err)
	}
	for _, route := range []string{"/v1/instance/activate/", "/v1/instance/trial/requests"} {
		input.URL = route
		if _, err := VerifyInstanceRequest(input); codeOf(err) != ErrMalformed {
			t.Fatalf("unsigned route %s: %v", route, err)
		}
	}
	input.URL = "/v1/instance/heartbeat?b=2&a=1"
	signature := received["marquekey-instance-signature"][0]
	if len(signature) != 4498 {
		t.Fatalf("signature is %d characters, want 4498", len(signature))
	}
	received["marquekey-instance-signature"] = []string{signature[:4497]}
	if _, err := VerifyInstanceRequest(input); codeOf(err) != ErrMalformed {
		t.Fatalf("short signature: %v", err)
	}
	received["marquekey-instance-signature"] = []string{signature}
	received["Marquekey-Instance-Key"] = received["marquekey-instance-key"]
	input.URL = "/v1/instance/heartbeat"
	if _, err := VerifyInstanceRequest(input); codeOf(err) != ErrMalformed {
		t.Fatalf("duplicate header: %v", err)
	}
}

func asError(err error, target **Error) bool {
	formatErr, ok := err.(*Error)
	*target = formatErr
	return ok
}

func TestCertificateAndRevocationSignersRereadTheirOutput(t *testing.T) {
	chain := newTestChain(t, ModeLive, CapabilityLicenseIssue)
	jwk, _ := PublicKeyToJWK(publicOf(testKey("issuer")))
	_, err := SignCertificate(CertificateClaims{
		Iss: chain.rootKid, Sub: "issuer", Aud: testProduct, Mod: ModeLive, Cnf: CertificateCnf{JWK: jwk},
		Iat: testNow, Nbf: testNow, Exp: testNow + 86400, Cap: []string{CapabilityLicenseIssue}, Mdl: 86400,
	}, testKey("root-live"))
	if codeOf(err) != ErrMalformed {
		t.Fatalf("certificate: %v", err)
	}
	_, err = SignRevocation(RevocationClaims{Iss: chain.rootKid, Aud: testProduct, Mod: ModeLive, Iat: testNow, Seq: 1, Revoked: []RevokedIssuer{{Kid: "issuer", At: testNow}}}, testKey("root-live"))
	if codeOf(err) != ErrMalformed {
		t.Fatalf("revocation: %v", err)
	}
}

func TestInstanceRequestFingerprintIsTheCanonHash(t *testing.T) {
	key := testKey("instance")
	jwk, _ := PublicKeyToJWK(publicOf(key))
	jkt, _ := Thumbprint(publicOf(key))
	body := []byte(`{"usage":{}}`)
	headers, err := SignInstanceRequest(SignInstanceRequestInput{Method: "POST", URL: "https://api.example.com/v1/instance/refresh", Body: body, License: "lic_1", Epoch: 3, Key: key, Now: testNow, Nonce: "AAAAAAAAAAAAAAAAAAAAAA"})
	if err != nil {
		t.Fatal(err)
	}
	bodyHash := sha256.Sum256(body)
	canon := strings.Join([]string{"MK-SIG1", "POST", "/v1/instance/refresh", "lic_1", jkt, "3", strconv.FormatInt(testNow, 10), "AAAAAAAAAAAAAAAAAAAAAA", hex.EncodeToString(bodyHash[:])}, "\n")
	digest := sha256.Sum256([]byte(canon))
	want := base64.RawURLEncoding.EncodeToString(digest[:])
	fingerprint, err := InstanceRequestFingerprint(InstanceRequestFingerprintInput{Method: "post", URL: "https://api.example.com/v1/instance/refresh", Body: body, Headers: headers})
	if err != nil || fingerprint != want {
		t.Fatalf("fingerprint %q %v, want %q", fingerprint, err, want)
	}
	received := map[string][]string{}
	for name, value := range headers {
		received[name] = []string{value}
	}
	verified, err := VerifyInstanceRequest(VerifyInstanceRequestInput{Method: "POST", URL: "/v1/instance/refresh", Body: body, Headers: received, JWK: jwk, Now: testNow})
	if err != nil || verified.Fingerprint != want {
		t.Fatalf("verified %q %v, want %q", verified.Fingerprint, err, want)
	}
	other, _ := InstanceRequestFingerprint(InstanceRequestFingerprintInput{Method: "POST", URL: "https://api.example.com/v1/instance/refresh", Body: []byte(`{}`), Headers: headers})
	if other == want {
		t.Fatal("a different body gives the same fingerprint")
	}
}
