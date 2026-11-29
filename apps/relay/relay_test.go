package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"marquekey.com/go/format"
)

const (
	testProduct = "prod_01JB7P9K2A"
	testIssuer  = "iss_01JB7Q2M4X8Z3D5F6G7H8J9K0M"
	testSub     = "lic_01JB7R1N8C"
	testAct     = "act_01JB7Q2M4X8Z3D5F6G7H8J9K0M"
	testDay     = int64(86400)
	testStart   = int64(1792310400)
)

type lab struct {
	t           *testing.T
	relay       *relay
	server      *httptest.Server
	seconds     int64
	rootKey     *format.SeedKey
	rootKid     string
	issuerKey   *format.SeedKey
	certificate string
	relaySeed   string
	jti         int
}

type instanceKey struct {
	key *format.SeedKey
	jkt string
}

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

func newRelayKey(t *testing.T) (string, *format.SeedKey) {
	t.Helper()
	seed, _, err := format.GenerateSigningKey()
	if err != nil {
		t.Fatal(err)
	}
	key, err := format.ParseSeed(seed)
	if err != nil {
		t.Fatal(err)
	}
	return seed, key
}

func newInstance(t *testing.T) instanceKey {
	t.Helper()
	key := newKey(t)
	jkt, err := format.Thumbprint(key.PublicKeyBytes())
	if err != nil {
		t.Fatal(err)
	}
	return instanceKey{key: key, jkt: jkt}
}

func certificateOf(t *testing.T, rootKey, issuerKey *format.SeedKey, now int64) (string, string) {
	t.Helper()
	rootPublic := rootKey.PublicKeyBytes()
	rootKid, err := format.Thumbprint(rootPublic)
	if err != nil {
		t.Fatal(err)
	}
	jwk, err := format.PublicKeyToJWK(issuerKey.PublicKeyBytes())
	if err != nil {
		t.Fatal(err)
	}
	certificate, err := format.SignCertificate(format.CertificateClaims{
		Iss: rootKid, Sub: testIssuer, Aud: testProduct, Mod: format.ModeTest, Cnf: format.CertificateCnf{JWK: jwk},
		Iat: now - testDay, Nbf: now - testDay, Exp: now + 400*testDay, Grace: 30 * testDay,
		Cap: []string{format.CapabilityLicenseIssue}, Features: []string{"*"}, Limits: map[string]int64{"seats": 1000},
		Mdl: 400 * testDay, Mac: 10,
	}, rootKey)
	if err != nil {
		t.Fatal(err)
	}
	return certificate, rootKid
}

func newLab(t *testing.T, edit func(*config)) *lab {
	t.Helper()
	rootKey, issuerKey := newKey(t), newKey(t)
	certificate, rootKid := certificateOf(t, rootKey, issuerKey, testStart)
	root, err := format.EncodePublicKey(format.ModeTest, rootKey.PublicKeyBytes())
	if err != nil {
		t.Fatal(err)
	}
	state := &store{dir: t.TempDir()}
	if err := state.prepare(testStart); err != nil {
		t.Fatal(err)
	}
	relaySeed, key := newRelayKey(t)
	settings := config{
		RelayID: "rly_01JB7Q2M4X8Z3D5F6G7H8J9K0M", ProductID: testProduct, Mode: "test", DocumentMode: format.ModeTest,
		PublicKey: publicKeyOf(key), Roots: []string{root}, RenewSeconds: 3600, WarnSeconds: 5 * testDay,
		RequestMaxAgeSeconds: 7 * testDay, MaxInstances: 100, BatchMaxRequests: 1000,
	}
	if edit != nil {
		edit(&settings)
	}
	l := &lab{t: t, seconds: testStart, rootKey: rootKey, rootKid: rootKid, issuerKey: issuerKey, certificate: certificate, relaySeed: relaySeed}
	l.relay = &relay{store: state, config: settings, key: key, now: func() time.Time { return time.Unix(l.seconds, 0) }}
	l.server = httptest.NewServer(l.relay.handler())
	t.Cleanup(l.server.Close)
	return l
}

func (l *lab) sign(instance string, iat int64, issuerKey *format.SeedKey, certificate, revocation string) string {
	l.t.Helper()
	l.jti++
	leaf, err := format.SignLicense(format.LicenseClaims{
		Iss: testIssuer, Aud: testProduct, Sub: testSub, Jti: fmt.Sprintf("doc_%04d", l.jti), Mod: format.ModeTest,
		Cnf: format.LicenseCnf{Jkt: instance}, Iat: iat, Nbf: iat - testDay, Exp: iat + 30*testDay, Grace: 14 * testDay,
		Plan: "plan_01JB7P9Z3D", Cus: "cus_01JB7R0F1Q", Features: []string{"sso"}, Limits: map[string]int64{"seats": 25},
		Term: &format.Term{Kind: format.TermSubscription, Interval: "P1M"}, Src: "https://licenses.example",
	}, issuerKey)
	if err != nil {
		l.t.Fatal(err)
	}
	bundle, err := format.FormatBundle(format.BundleParts{LeafTyp: format.TypLicense, Certificate: certificate, Leaf: leaf, Revocation: revocation})
	if err != nil {
		l.t.Fatal(err)
	}
	return bundle
}

func (l *lab) bundle(instance string, iat int64) string {
	return l.sign(instance, iat, l.issuerKey, l.certificate, "")
}

func (l *lab) post(route, token string) (int, map[string]any) {
	l.t.Helper()
	data, _ := json.Marshal(map[string]any{"request": token, "usage": map[string]int64{}})
	response, err := http.Post(l.server.URL+"/v1/instance/"+route, "application/json", bytes.NewReader(data))
	if err != nil {
		l.t.Fatal(err)
	}
	defer response.Body.Close()
	var body map[string]any
	_ = json.NewDecoder(response.Body).Decode(&body)
	return response.StatusCode, body
}

func (l *lab) input(i instanceKey) format.CreateRequestInput {
	return format.CreateRequestInput{Key: i.key, Product: testProduct, Now: l.seconds}
}

func (l *lab) activationToken(i instanceKey) string {
	l.t.Helper()
	created, err := format.CreateActivationRequest(format.CreateActivationRequestInput{
		CreateRequestInput: l.input(i), Mode: format.ModeTest,
		Credential: format.LicenseCredential{LicenseKeyHash: base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32))},
	})
	if err != nil {
		l.t.Fatal(err)
	}
	return created.Token
}

func (l *lab) refreshToken(i instanceKey) string {
	l.t.Helper()
	created, err := format.CreateRefreshRequest(format.CreateRefreshRequestInput{CreateRequestInput: l.input(i), Sub: testSub})
	if err != nil {
		l.t.Fatal(err)
	}
	return created.Token
}

func (l *lab) deactivationToken(i instanceKey) string {
	l.t.Helper()
	created, err := format.CreateDeactivationRequest(format.CreateDeactivationRequestInput{CreateRequestInput: l.input(i), Sub: testSub})
	if err != nil {
		l.t.Fatal(err)
	}
	return created.Token
}

func (l *lab) export() (exportSummary, []string) {
	l.t.Helper()
	var file []byte
	summary, err := l.relay.export(false, func(data []byte) error {
		file = data
		return nil
	})
	if err != nil {
		l.t.Fatal(err)
	}
	return summary, strings.Split(strings.TrimSpace(string(file)), "\n")
}

func (l *lab) load(lines ...resultLine) importSummary {
	l.t.Helper()
	var file bytes.Buffer
	for _, line := range lines {
		data, err := json.Marshal(line)
		if err != nil {
			l.t.Fatal(err)
		}
		file.Write(data)
		file.WriteByte('\n')
	}
	summary, err := l.relay.importFile(&file)
	if err != nil {
		l.t.Fatal(err)
	}
	return summary
}

func (l *lab) activated(i instanceKey) string {
	l.t.Helper()
	token := l.activationToken(i)
	if status, body := l.post("activate", token); status != http.StatusConflict || body["code"] != codeQueued || body["relay"] != true {
		l.t.Fatalf("queued %d %v", status, body)
	}
	l.export()
	bundle := l.bundle(i.jkt, l.seconds)
	l.load(resultLine{RequestHash: requestHash(token), OK: true, Bundle: bundle, ActivationID: testAct})
	status, body := l.post("activate", l.activationToken(i))
	if status != http.StatusOK || body["bundle"] != bundle || body["activationId"] != testAct || body["relay"] != true {
		l.t.Fatalf("activated %d %v", status, body)
	}
	return bundle
}

func tokenOf(t *testing.T, line string) string {
	t.Helper()
	var parsed exportedLine
	if err := json.Unmarshal([]byte(line), &parsed); err != nil {
		t.Fatal(err)
	}
	return parsed.Request
}

func TestActivationRoundTrip(t *testing.T) {
	l := newLab(t, nil)
	l.activated(newInstance(t))
}

func TestRefreshAnswersTheLastBundleAndQueuesOnlyTheNewestRequest(t *testing.T) {
	l := newLab(t, nil)
	instance := newInstance(t)
	first := l.activated(instance)
	status, body := l.post("refresh", l.refreshToken(instance))
	if status != http.StatusOK || body["relay"] != true || body["changed"] != false || body["bundle"] != first {
		t.Fatalf("refresh %d %v", status, body)
	}
	l.seconds += 60
	newest := l.refreshToken(instance)
	if status, _ := l.post("heartbeat", newest); status != http.StatusOK {
		t.Fatalf("heartbeat %d", status)
	}
	_, lines := l.export()
	if len(lines) != 2 || tokenOf(t, lines[0]) != newest {
		t.Fatalf("lines %v", lines)
	}
	l.seconds += 60
	second := l.bundle(instance.jkt, l.seconds)
	l.load(resultLine{RequestHash: requestHash(newest), OK: true, Bundle: second})
	status, body = l.post("heartbeat", l.refreshToken(instance))
	if status != http.StatusOK || body["changed"] != true || body["bundle"] != nil {
		t.Fatalf("heartbeat %d %v", status, body)
	}
	l.seconds += 60
	status, body = l.post("refresh", l.refreshToken(instance))
	if status != http.StatusOK || body["changed"] != true || body["bundle"] != second {
		t.Fatalf("refresh %d %v", status, body)
	}
	_, body = l.post("heartbeat", l.refreshToken(instance))
	if body["changed"] != false {
		t.Fatalf("heartbeat %v", body)
	}
}

func TestARequestOfAnotherKeyIsRefused(t *testing.T) {
	l := newLab(t, nil)
	l.activated(newInstance(t))
	status, body := l.post("refresh", l.refreshToken(newInstance(t)))
	if status != http.StatusNotFound || body["code"] != codeNotFound || body["relay"] != true {
		t.Fatalf("refresh %d %v", status, body)
	}
	broken := l.refreshToken(newInstance(t))
	status, _ = l.post("refresh", broken[:len(broken)-4]+"AAAA")
	if status != http.StatusBadRequest {
		t.Fatalf("broken %d", status)
	}
	status, body = l.post("refresh", "")
	if status != http.StatusBadRequest {
		t.Fatalf("empty %d %v", status, body)
	}
}

func TestABundleWithALowerIatIsNeverDelivered(t *testing.T) {
	l := newLab(t, nil)
	instance := newInstance(t)
	current := l.activated(instance)
	older := l.bundle(instance.jkt, l.seconds-60)
	summary := l.load(resultLine{RequestHash: "ab", OK: true, Bundle: older})
	if summary.Stale != 1 || summary.Bundles != 0 {
		t.Fatalf("summary %+v", summary)
	}
	_, body := l.post("refresh", l.refreshToken(instance))
	if body["bundle"] != current || body["changed"] != false {
		t.Fatalf("refresh %v", body)
	}
}

func TestAnAnsweredRequestLeavesTheQueueEvenWhenItsBundleIsNotNewer(t *testing.T) {
	l := newLab(t, nil)
	instance := newInstance(t)
	current := l.activated(instance)
	token := l.refreshToken(instance)
	l.post("heartbeat", token)
	l.export()
	summary := l.load(resultLine{RequestHash: requestHash(token), OK: true, Bundle: l.bundle(instance.jkt, l.seconds)})
	status, err := l.relay.status()
	if err != nil || summary.Stale != 1 || status.Pending != 0 {
		t.Fatalf("summary %+v status %+v %v", summary, status, err)
	}
	_, body := l.post("refresh", l.refreshToken(instance))
	if body["bundle"] != current {
		t.Fatalf("refresh %v", body)
	}
}

func TestTheRelayOnlyStoresDocumentsOfTheRootsItTrusts(t *testing.T) {
	l := newLab(t, nil)
	instance := newInstance(t)
	token := l.activationToken(instance)
	l.post("activate", token)
	l.export()
	untrusted := newKey(t)
	ownCertificate, _ := certificateOf(t, untrusted, untrusted, l.seconds)
	forged := l.sign(instance.jkt, l.seconds, untrusted, ownCertificate, "")
	summary := l.load(resultLine{RequestHash: requestHash(token), OK: true, Bundle: forged, ActivationID: testAct})
	if summary.UnknownRoot != 1 || summary.Bundles != 0 {
		t.Fatalf("summary %+v", summary)
	}
	if status, body := l.post("activate", l.activationToken(instance)); status != http.StatusConflict {
		t.Fatalf("activate %d %v", status, body)
	}
}

func TestAnExpiredRequestIsDroppedAndAnsweredOnce(t *testing.T) {
	l := newLab(t, nil)
	instance := newInstance(t)
	l.activated(instance)
	if status, _ := l.post("heartbeat", l.refreshToken(instance)); status != http.StatusOK {
		t.Fatal("heartbeat")
	}
	l.seconds += 5*testDay + 60
	status, err := l.relay.status()
	if err != nil || len(status.Old) != 1 {
		t.Fatalf("status %+v %v", status, err)
	}
	l.seconds += 2 * testDay
	summary, _ := l.export()
	if summary.Expired != 1 || summary.Requests != 0 {
		t.Fatalf("summary %+v", summary)
	}
	_, body := l.post("heartbeat", l.refreshToken(instance))
	if body["reason"] != reasonExpired || body["serverStatus"] != statusActive {
		t.Fatalf("heartbeat %v", body)
	}
	_, body = l.post("heartbeat", l.refreshToken(instance))
	if body["reason"] != nil {
		t.Fatalf("heartbeat %v", body)
	}
}

func TestExportIsSignedAndStopsAtTheBatchSize(t *testing.T) {
	l := newLab(t, func(settings *config) { settings.BatchMaxRequests = 1 })
	l.post("activate", l.activationToken(newInstance(t)))
	l.seconds++
	l.post("activate", l.activationToken(newInstance(t)))
	summary, lines := l.export()
	if summary.Requests != 1 || summary.Left != 1 || len(lines) != 2 {
		t.Fatalf("summary %+v lines %d", summary, len(lines))
	}
	var trailer exportTrailer
	if err := json.Unmarshal([]byte(lines[1]), &trailer); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256([]byte(lines[0] + "\n"))
	canon := strings.Join([]string{"MK-RELAY1", trailer.Relay, trailer.ExportedAt, "", hex.EncodeToString(sum[:])}, "\n")
	if err := format.Verify(l.relay.config.PublicKey, format.DomainRelayBatch, []byte(canon), trailer.Signature); err != nil {
		t.Fatalf("the export is not signed by the relay key: %v", err)
	}
	for _, domain := range []format.Domain{format.DomainJWS, format.DomainInstanceRequest} {
		if format.Verify(l.relay.config.PublicKey, domain, []byte(canon), trailer.Signature) == nil {
			t.Fatalf("the export signature verifies in %s", domain)
		}
	}
	again, _ := l.export()
	if again.Requests != 1 || again.Left != 0 {
		t.Fatalf("again %+v", again)
	}
}

func TestAFailedLineReachesTheInstance(t *testing.T) {
	l := newLab(t, nil)
	instance := newInstance(t)
	token := l.activationToken(instance)
	l.post("activate", token)
	l.export()
	l.load(resultLine{RequestHash: requestHash(token), Code: codeNotLicensed})
	status, body := l.post("activate", l.activationToken(instance))
	if status != http.StatusForbidden || body["code"] != codeNotLicensed {
		t.Fatalf("activate %d %v", status, body)
	}
	if status, body := l.post("activate", l.activationToken(instance)); status != http.StatusConflict {
		t.Fatalf("activate %d %v", status, body)
	}
	other := newInstance(t)
	l.activated(other)
	refresh := l.refreshToken(other)
	l.post("heartbeat", refresh)
	l.export()
	l.load(resultLine{RequestHash: requestHash(refresh), Code: "epoch_conflict"})
	_, body = l.post("heartbeat", l.refreshToken(other))
	if body["reason"] != "epoch_conflict" || body["serverStatus"] != statusActive {
		t.Fatalf("heartbeat %v", body)
	}
}

func TestDeactivationIsQueuedAndForgottenOnImport(t *testing.T) {
	l := newLab(t, nil)
	instance := newInstance(t)
	l.activated(instance)
	token := l.deactivationToken(instance)
	if status, body := l.post("deactivate", token); status != http.StatusOK || body["relay"] != true {
		t.Fatalf("deactivate %d %v", status, body)
	}
	if status, _ := l.post("refresh", l.refreshToken(instance)); status != http.StatusNotFound {
		t.Fatalf("refresh %d", status)
	}
	l.export()
	summary := l.load(resultLine{RequestHash: requestHash(token), OK: true})
	if summary.Deactivated != 1 {
		t.Fatalf("summary %+v", summary)
	}
	if status, _ := l.post("deactivate", l.deactivationToken(instance)); status != http.StatusNotFound {
		t.Fatalf("deactivate %d", status)
	}
}

func TestRevocationsOfImportedBundlesAreServed(t *testing.T) {
	l := newLab(t, nil)
	instance := newInstance(t)
	token := l.activationToken(instance)
	l.post("activate", token)
	l.export()
	revocation, err := format.SignRevocation(format.RevocationClaims{
		Iss: l.rootKid, Aud: testProduct, Mod: format.ModeTest, Seq: 3, Iat: l.seconds,
		Revoked: []format.RevokedIssuer{{Kid: "iss_01JB7Q2M4X8Z3D5F6G7H8J9K0N", At: l.seconds}},
	}, l.rootKey)
	if err != nil {
		t.Fatal(err)
	}
	bundle := l.sign(instance.jkt, l.seconds, l.issuerKey, l.certificate, revocation)
	l.load(resultLine{RequestHash: requestHash(token), OK: true, Bundle: bundle, ActivationID: testAct})
	response, err := http.Get(l.server.URL + "/v1/instance/revocations?aud=" + testProduct + "&mod=test")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var text bytes.Buffer
	_, _ = text.ReadFrom(response.Body)
	if response.StatusCode != http.StatusOK || text.String() != revocation {
		t.Fatalf("revocations %d %q", response.StatusCode, text.String())
	}
}

func TestOnlyTheLicensesOfTheRelayAreServed(t *testing.T) {
	l := newLab(t, func(settings *config) { settings.LicenseIDs = []string{"lic_01JB7R1N8D"} })
	if status, body := l.post("refresh", l.refreshToken(newInstance(t))); status != http.StatusUnprocessableEntity || body["code"] != codeMismatch {
		t.Fatalf("refresh %d %v", status, body)
	}
}

func TestAnUnknownRouteAnswersAsARelay(t *testing.T) {
	l := newLab(t, nil)
	response, err := http.Get(l.server.URL + "/v1/instance/artifacts/latest")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var body map[string]any
	_ = json.NewDecoder(response.Body).Decode(&body)
	if response.StatusCode != http.StatusNotFound || body["relay"] != true {
		t.Fatalf("response %d %v", response.StatusCode, body)
	}
}

func TestInitAndConfigure(t *testing.T) {
	dir := t.TempDir()
	var out bytes.Buffer
	if err := run([]string{"init", "--state", dir}, &out, &out); err != nil {
		t.Fatal(err)
	}
	public := strings.TrimSpace(out.String())
	if len(public) != 2646 {
		t.Fatalf("the public key has %d characters", len(public))
	}
	info, err := os.Stat(filepath.Join(dir, keyFile))
	if err != nil || info.Mode().Perm() != 0o600 || info.Size() != format.SeedLength {
		t.Fatalf("key file %v %v", info, err)
	}
	out.Reset()
	if err := run([]string{"init", "--state", dir}, &out, &out); err != nil || strings.TrimSpace(out.String()) != public {
		t.Fatalf("second init %q %v", out.String(), err)
	}
	file := dir + "/downloaded.json"
	settings := newLab(t, nil).relay.config
	if err := (&store{}).writeJSON(file, settings); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"configure", "--state", dir, file}, &out, &out); err == nil {
		t.Fatal("a config of another key must be refused")
	}
	settings.PublicKey = public
	if err := (&store{}).writeJSON(file, settings); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"configure", "--state", dir, file}, &out, &out); err != nil {
		t.Fatal(err)
	}
	out.Reset()
	if err := run([]string{"status", "--state", dir}, &out, &out); err != nil || !strings.Contains(out.String(), "pending 0") {
		t.Fatalf("status %q %v", out.String(), err)
	}
}

func TestEveryRelayProblemHasTheStatusOfTheFrozenCatalog(t *testing.T) {
	codes := []string{codeQueued, codeNotFound, codeInvalid, codeNotLicensed, codeMismatch, codeUnknown, codeModeMismatch, codeClockSkew, codeInternal, codeFull, codeRouteNotFound}
	for _, code := range codes {
		if _, ok := catalogStatuses[code]; !ok {
			t.Errorf("%s is not a code of the catalog", code)
		}
	}
	l := newLab(t, func(settings *config) { settings.LicenseIDs = []string{"lic_01JB7R1N8D"} })
	instance := newInstance(t)
	live, err := format.CreateActivationRequest(format.CreateActivationRequestInput{
		CreateRequestInput: l.input(instance), Mode: format.ModeLive,
		Credential: format.LicenseCredential{LicenseKeyHash: base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32))},
	})
	if err != nil {
		t.Fatal(err)
	}
	other := l.input(instance)
	other.Product = "prod_01JB7P9K2B"
	foreign, err := format.CreateRefreshRequest(format.CreateRefreshRequestInput{CreateRequestInput: other, Sub: testSub})
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		route, token, code string
	}{
		{"refresh", l.refreshToken(instance), codeMismatch},
		{"refresh", foreign.Token, codeUnknown},
		{"activate", live.Token, codeModeMismatch},
		{"activate", "", codeInvalid},
	}
	for _, check := range cases {
		status, body := l.post(check.route, check.token)
		if body["code"] != check.code || status != catalogStatuses[check.code] {
			t.Errorf("%s answers %d %v, the catalog says %d %s", check.route, status, body["code"], catalogStatuses[check.code], check.code)
		}
	}
	response, err := http.Get(l.server.URL + "/v1/instance/revocations?aud=prod_01JB7P9K2B&mod=test")
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if response.StatusCode != catalogStatuses[codeUnknown] {
		t.Errorf("revocations of another product answer %d", response.StatusCode)
	}
	for _, code := range []string{codeNotLicensed, "epoch_conflict", "license_revoked"} {
		if refused(code).Status != catalogStatuses[code] {
			t.Errorf("a refusal %s answers %d", code, refused(code).Status)
		}
	}
}

func TestTheRelayHoldsMaxInstancesAndFreesTheSlotOfADeactivatedInstance(t *testing.T) {
	l := newLab(t, func(settings *config) { settings.MaxInstances = 4 })
	instances := []instanceKey{newInstance(t), newInstance(t), newInstance(t), newInstance(t)}
	for _, instance := range instances {
		l.activated(instance)
	}
	fifth := newInstance(t)
	if status, body := l.post("activate", l.activationToken(fifth)); status != http.StatusServiceUnavailable || body["code"] != codeFull {
		t.Fatalf("a fifth instance in a relay of four answers %d %v", status, body)
	}
	deactivation := l.deactivationToken(instances[0])
	l.post("deactivate", deactivation)
	l.export()
	if summary := l.load(resultLine{RequestHash: requestHash(deactivation), OK: true}); summary.Deactivated != 1 {
		t.Fatalf("summary %+v", summary)
	}
	if count, err := l.relay.store.instanceCount(); err != nil || count != 3 {
		t.Fatalf("instances %d %v", count, err)
	}
	if status, body := l.post("activate", l.activationToken(fifth)); status != http.StatusConflict || body["code"] != codeQueued {
		t.Fatalf("the freed slot is not given to a new instance: %d %v", status, body)
	}
}

func TestAnExpiredActivationQueuesTheNextAttempt(t *testing.T) {
	l := newLab(t, nil)
	instance := newInstance(t)
	l.post("activate", l.activationToken(instance))
	l.export()
	l.seconds += 8 * testDay
	if summary, _ := l.export(); summary.Expired != 1 {
		t.Fatalf("summary %+v", summary)
	}
	token := l.activationToken(instance)
	if status, body := l.post("activate", token); status != http.StatusConflict || body["code"] != codeQueued {
		t.Fatalf("the attempt after the expiry is refused instead of queued: %d %v", status, body)
	}
	_, lines := l.export()
	if len(lines) != 2 || tokenOf(t, lines[0]) != token {
		t.Fatalf("lines %v", lines)
	}
}

func TestAFailedLineReachesTheInstanceAfterCheckInsBetweenExportAndImport(t *testing.T) {
	l := newLab(t, nil)
	instance := newInstance(t)
	l.activated(instance)
	exported := l.refreshToken(instance)
	l.post("heartbeat", exported)
	l.export()
	l.seconds += 600
	l.post("heartbeat", l.refreshToken(instance))
	summary := l.load(resultLine{RequestHash: requestHash(exported), Code: "epoch_conflict"})
	if summary.Failed != 1 || summary.Unknown != 0 {
		t.Fatalf("summary %+v", summary)
	}
	l.seconds += 600
	if _, body := l.post("heartbeat", l.refreshToken(instance)); body["reason"] != "epoch_conflict" {
		t.Fatalf("the epoch_conflict of the exported request never reaches the instance: %v", body)
	}
}

func TestTheRelayKeepsTheExportedRequestAndAnswersItsFingerprint(t *testing.T) {
	l := newLab(t, nil)
	instance := newInstance(t)
	l.activated(instance)
	exported := l.refreshToken(instance)
	if _, body := l.post("heartbeat", exported); body["req"] != fingerprintOf(exported) {
		t.Fatalf("heartbeat %v", body)
	}
	l.export()
	var newest string
	for range 8 {
		l.seconds += 3600
		newest = l.refreshToken(instance)
		if _, body := l.post("refresh", newest); body["req"] != fingerprintOf(exported) {
			t.Fatalf("a check-in after the export answers %v instead of the exported request", body["req"])
		}
	}
	if summary, _ := l.export(); summary.Requests != 0 {
		t.Fatalf("a second request of the instance was exported while the first is awaited: %+v", summary)
	}
	if status, err := l.relay.status(); err != nil || status.Pending != 2 || status.Unexported != 1 {
		t.Fatalf("status %+v %v", status, err)
	}
	answer := l.bundle(instance.jkt, l.seconds)
	if summary := l.load(resultLine{RequestHash: requestHash(exported), OK: true, Bundle: answer}); summary.Bundles != 1 {
		t.Fatalf("summary %+v", summary)
	}
	_, lines := l.export()
	if len(lines) != 2 || tokenOf(t, lines[0]) != newest {
		t.Fatalf("the newest request is not exported after the import: %v", lines)
	}
	l.seconds += 3600
	if _, body := l.post("refresh", l.refreshToken(instance)); body["bundle"] != answer || body["req"] != fingerprintOf(newest) {
		t.Fatalf("refresh %v", body)
	}
}

func TestAnExpiredExportedRequestGivesWayToTheNewestOne(t *testing.T) {
	l := newLab(t, nil)
	instance := newInstance(t)
	l.activated(instance)
	l.post("heartbeat", l.refreshToken(instance))
	l.export()
	l.seconds += 6 * testDay
	newest := l.refreshToken(instance)
	l.post("heartbeat", newest)
	l.seconds += testDay + 60
	summary, lines := l.export()
	if summary.Expired != 1 || summary.Requests != 1 || tokenOf(t, lines[0]) != newest {
		t.Fatalf("summary %+v lines %v", summary, lines)
	}
	if _, body := l.post("heartbeat", l.refreshToken(instance)); body["reason"] != nil || body["req"] != fingerprintOf(newest) {
		t.Fatalf("heartbeat %v", body)
	}
}

func TestABundleOfARootTheRelayDoesNotKnowIsRejectedVisiblyAndTheNewConfigTakesTheNextOne(t *testing.T) {
	l := newLab(t, nil)
	instance := newInstance(t)
	current := l.activated(instance)
	newRoot := newKey(t)
	newRootPublic, err := format.EncodePublicKey(format.ModeTest, newRoot.PublicKeyBytes())
	if err != nil {
		t.Fatal(err)
	}
	secondCertificate, _ := certificateOf(t, newRoot, l.issuerKey, l.seconds)
	l.seconds += 60
	token := l.refreshToken(instance)
	l.post("heartbeat", token)
	l.export()
	l.seconds += 60
	rotated := l.sign(instance.jkt, l.seconds, l.issuerKey, secondCertificate, "")
	summary := l.load(resultLine{RequestHash: requestHash(token), OK: true, Bundle: rotated})
	if summary.UnknownRoot != 1 || summary.Bundles != 0 || summary.Failed != 0 {
		t.Fatalf("summary %+v", summary)
	}
	if _, body := l.post("refresh", l.refreshToken(instance)); body["bundle"] != current || body["changed"] != false {
		t.Fatalf("refresh %v", body)
	}
	var out bytes.Buffer
	if err := l.relay.store.writeKey(l.relaySeed); err != nil {
		t.Fatal(err)
	}
	if err := l.relay.store.writeJSON(l.relay.store.configPath(), l.relay.config); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"status", "--state", l.relay.store.dir}, &out, &out); err != nil || !strings.Contains(out.String(), "Download the relay config again") {
		t.Fatalf("status %q %v", out.String(), err)
	}
	l.seconds += 60
	next := l.refreshToken(instance)
	l.post("heartbeat", next)
	_, lines := l.export()
	if len(lines) != 2 || tokenOf(t, lines[0]) != next {
		t.Fatalf("the next request has to leave with the next export: %v", lines)
	}
	answer := t.TempDir() + "/answer.mkbatch"
	line, _ := json.Marshal(resultLine{RequestHash: requestHash(next), OK: true, Bundle: rotated})
	if err := os.WriteFile(answer, append(line, '\n'), 0o600); err != nil {
		t.Fatal(err)
	}
	out.Reset()
	err = run([]string{"import", "--state", l.relay.store.dir, answer}, &out, &out)
	if err == nil || !strings.Contains(err.Error(), "marquekey-relay configure") {
		t.Fatalf("import has to fail with the next step: %q %v", out.String(), err)
	}
	downloaded := l.relay.config
	downloaded.Roots = append([]string{newRootPublic}, downloaded.Roots...)
	file := t.TempDir() + "/config.json"
	if err := l.relay.store.writeJSON(file, downloaded); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"configure", "--state", l.relay.store.dir, file}, &out, &out); err != nil {
		t.Fatal(err)
	}
	out.Reset()
	if err := run([]string{"status", "--state", l.relay.store.dir}, &out, &out); err != nil || strings.Contains(out.String(), "error:") {
		t.Fatalf("status after configure %q %v", out.String(), err)
	}
	l.relay.config = downloaded
	l.seconds += 60
	last := l.refreshToken(instance)
	l.post("heartbeat", last)
	l.export()
	if summary := l.load(resultLine{RequestHash: requestHash(last), OK: true, Bundle: rotated}); summary.Bundles != 1 {
		t.Fatalf("summary after configure %+v", summary)
	}
	if _, body := l.post("refresh", l.refreshToken(instance)); body["bundle"] != rotated || body["changed"] != true {
		t.Fatalf("refresh after configure %v", body)
	}
}

func TestARefusedOrExpiredActivationLeavesItsSlotAndIsForgottenAfterTheRequestAge(t *testing.T) {
	l := newLab(t, func(settings *config) { settings.MaxInstances = 2 })
	refused, expired := newInstance(t), newInstance(t)
	refusedToken := l.activationToken(refused)
	l.post("activate", refusedToken)
	l.export()
	l.load(resultLine{RequestHash: requestHash(refusedToken), Code: "license_not_found"})
	l.post("activate", l.activationToken(expired))
	l.export()
	l.seconds += 8 * testDay
	if summary, _ := l.export(); summary.Expired != 1 {
		t.Fatalf("summary %+v", summary)
	}
	if count, err := l.relay.store.instanceCount(); err != nil || count != 0 {
		t.Fatalf("a refused and an expired activation still hold %d slots %v", count, err)
	}
	first, second, third := newInstance(t), newInstance(t), newInstance(t)
	for _, instance := range []instanceKey{first, second} {
		if status, body := l.post("activate", l.activationToken(instance)); status != http.StatusConflict || body["code"] != codeQueued {
			t.Fatalf("a new instance is not queued: %d %v", status, body)
		}
	}
	if status, body := l.post("activate", l.activationToken(third)); status != http.StatusServiceUnavailable || body["code"] != codeFull {
		t.Fatalf("a third queued activation in a relay of two answers %d %v", status, body)
	}
	if status, body := l.post("activate", l.activationToken(expired)); status != http.StatusServiceUnavailable || body["code"] != codeFull {
		t.Fatalf("an expired activation queued again past the limit: %d %v", status, body)
	}
	for range 2 {
		l.seconds += 8 * testDay
		l.export()
	}
	entries, err := os.ReadDir(l.relay.store.path(activationsFolder))
	if err != nil || len(entries) != 0 {
		t.Fatalf("closed activations are kept after the request age: %d %v", len(entries), err)
	}
}

func TestOpeningAStateWithoutQueuedMarkersCountsItsQueuedActivationsAndKeepsOldRefusals(t *testing.T) {
	l := newLab(t, nil)
	l.post("activate", l.activationToken(newInstance(t)))
	refused := newInstance(t)
	refusedToken := l.activationToken(refused)
	l.post("activate", refusedToken)
	l.export()
	l.load(resultLine{RequestHash: requestHash(refusedToken), Code: codeNotLicensed})
	record, err := l.relay.store.activation(refused.jkt, base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32)))
	if err != nil || record == nil {
		t.Fatalf("record %v %v", record, err)
	}
	record.ClosedAt = 0
	if err := l.relay.store.saveActivation(record); err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(l.relay.store.path(queuedFolder)); err != nil {
		t.Fatal(err)
	}
	if err := l.relay.store.prepare(l.seconds); err != nil {
		t.Fatal(err)
	}
	if count, err := l.relay.store.instanceCount(); err != nil || count != 1 {
		t.Fatalf("instances %d %v", count, err)
	}
	l.export()
	if status, body := l.post("activate", l.activationToken(refused)); status != http.StatusForbidden || body["code"] != codeNotLicensed {
		t.Fatalf("a refusal of an older state is forgotten at once: %d %v", status, body)
	}
}
