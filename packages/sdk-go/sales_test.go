package marquekey

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"marquekey.com/go/format"
)

const (
	testSlug      = "cli"
	testPackage   = "acme-linux-amd64.tar.gz"
	testReturnURL = "https://panel.acme.test/license"
)

type testFile struct {
	id      string
	path    string
	content []byte
}

type testRelease struct {
	manifest string
	slug     string
	channel  string
	files    []*testFile
}

type releaseInput struct {
	sub     string
	slug    string
	channel string
	pub     int64
	iat     int64
	exp     int64
	files   map[string]string
}

func nextTestID(prefix string, n int) string {
	return prefix + "01JC0B8Y2N4X8Z3D5F6G7H8J" + string(rune('A'+n/10)) + string(rune('A'+n%10))
}

func (s *testServer) publish(t *testing.T, input releaseInput) *testRelease {
	t.Helper()
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.clock.now().Unix()
	if input.slug == "" {
		input.slug = testSlug
	}
	if input.channel == "" {
		input.channel = "stable"
	}
	if input.pub == 0 {
		input.pub = now
	}
	if input.iat == 0 {
		input.iat = now
	}
	if input.exp == 0 {
		input.exp = input.iat + testLife
	}
	if input.sub == "" {
		input.sub = nextTestID("art_", len(s.releases))
	}
	release := &testRelease{slug: input.slug, channel: input.channel}
	claims := format.ArtifactManifestClaims{
		Iss: testIssuer, Aud: testProduct, Mod: format.ModeTest, Sub: input.sub, Name: input.slug,
		Iat: input.iat, Exp: input.exp, Version: "1.0.0", Channel: input.channel, Pub: input.pub,
	}
	for path, text := range input.files {
		file := &testFile{id: nextTestID("arf_", len(s.releases)*10+len(release.files)), path: path, content: []byte(text)}
		digest := sha256.Sum256(file.content)
		claims.Files = append(claims.Files, format.ArtifactFile{Path: path, Size: int64(len(text)), SHA256: hex.EncodeToString(digest[:])})
		release.files = append(release.files, file)
	}
	leaf, err := format.SignArtifactManifest(claims, s.issuerKey)
	if err != nil {
		t.Fatal(err)
	}
	release.manifest, err = format.FormatBundle(format.BundleParts{LeafTyp: format.TypArtifactManifest, Certificate: s.certificate, Leaf: leaf})
	if err != nil {
		t.Fatal(err)
	}
	s.releases = append(s.releases, release)
	return release
}

func (s *testServer) withdraw(release *testRelease) {
	s.mu.Lock()
	defer s.mu.Unlock()
	kept := s.releases[:0]
	for _, candidate := range s.releases {
		if candidate != release {
			kept = append(kept, candidate)
		}
	}
	s.releases = kept
}

func (s *testServer) tamper(release *testRelease, change func(content []byte) []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	release.files[0].content = change(release.files[0].content)
}

func (s *testServer) latest(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	channel := query.Get("channel")
	if channel == "" {
		channel = "stable"
	}
	for at := len(s.releases) - 1; at >= 0; at-- {
		release := s.releases[at]
		if release.slug != query.Get("slug") || release.channel != channel {
			continue
		}
		files := []map[string]any{}
		for _, file := range release.files {
			files = append(files, map[string]any{"fileId": file.id, "path": file.path})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"manifest": release.manifest, "files": files})
		return
	}
	problemReply(w, "not_found", http.StatusNotFound)
}

func (s *testServer) serveFile(w http.ResponseWriter, fileID string) {
	if fileID == "redirect" {
		w.Header().Set("Location", "https://elsewhere.example.com")
		w.WriteHeader(http.StatusFound)
		return
	}
	for _, release := range s.releases {
		for _, file := range release.files {
			if file.id == fileID {
				_, _ = w.Write(file.content)
				return
			}
		}
	}
	w.WriteHeader(http.StatusNotFound)
}

func (s *testServer) activatedAnswer(verified format.VerifiedRequest[format.ActivationRequestClaims], now int64) map[string]any {
	s.activations[verified.JKT] = &testActivation{jwk: verified.Claims.JWK, epoch: verified.Claims.Epoch}
	answer := s.timestamps(now)
	answer["activationId"], answer["bundle"] = "act_01JB7Q2M4X8Z3D5F6G7H8J9K0M", s.sign(verified.JKT, verified.Fingerprint)
	return answer
}

func (s *testServer) redeem(w http.ResponseWriter, body []byte, now int64) map[string]any {
	var input struct {
		Request string `json:"request"`
	}
	_ = json.Unmarshal(body, &input)
	verified, err := format.VerifyActivationRequest(input.Request, format.ActivationRequestOptions{Product: testProduct, Mode: format.ModeTest, Channel: format.ChannelNetwork, Now: now})
	if err != nil || verified.Claims.Lkh != "" || s.codes[verified.Claims.Alc] != "valid" {
		problemReply(w, "activation_code_invalid", http.StatusUnprocessableEntity)
		return nil
	}
	s.codes[verified.Claims.Alc] = "used"
	return s.activatedAnswer(verified, now)
}

func (s *testServer) claim(w http.ResponseWriter, body []byte, now int64) map[string]any {
	var input struct {
		Claim string `json:"claim"`
	}
	_ = json.Unmarshal(body, &input)
	verified, err := format.VerifyTrialClaim(input.Claim, format.TrialClaimOptions{Product: testProduct, Now: now})
	if err != nil || s.trials[verified.Claims.Nonce] != verified.JKT {
		problemReply(w, "trial_pending", http.StatusNotFound)
		return nil
	}
	s.activations[verified.JKT] = &testActivation{jwk: verified.Claims.JWK, epoch: 0}
	answer := s.timestamps(now)
	answer["activationId"], answer["bundle"] = "act_01JB7Q2M4X8Z3D5F6G7H8J9K0M", s.sign(verified.JKT, verified.Fingerprint)
	return answer
}

func (s *testServer) keepTrialRequest(w http.ResponseWriter, body []byte, now int64) {
	var input struct {
		Request string `json:"request"`
		Mode    string `json:"mode"`
	}
	_ = json.Unmarshal(body, &input)
	if _, err := format.VerifyTrialRequest(input.Request, format.TrialRequestOptions{Product: testProduct, Now: now}); err != nil {
		problemReply(w, "invalid_request", http.StatusUnprocessableEntity)
		return
	}
	if input.Mode != string(format.ModeTest) || !strings.Contains(s.trialOffer, `"available":true`) {
		problemReply(w, "trials_disabled", http.StatusNotFound)
		return
	}
	id := fmt.Sprintf("trq_%022d", len(s.requests)+1)
	s.requests[id] = input.Request
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(w).Encode(map[string]string{"url": s.url + "/acme/trial#id=" + id})
}

func (s *testServer) offerTrial() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.trialOffer = `{"available":true,"days":14,"url":"` + s.url + `/acme/trial"}`
}

func (s *testServer) approveTrial(t *testing.T, link string) {
	t.Helper()
	parsed, err := url.Parse(link)
	if err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	token, found := s.requests[strings.TrimPrefix(parsed.Fragment, "id=")]
	if !found {
		t.Fatalf("unknown trial request %q", link)
	}
	verified, err := format.VerifyTrialRequest(token, format.TrialRequestOptions{Product: testProduct, Now: s.clock.now().Unix()})
	if err != nil {
		t.Fatal(err)
	}
	s.trials[verified.Claims.Nonce] = verified.JKT
}

func (s *testServer) issueCode(t *testing.T, code string) {
	t.Helper()
	hash, err := format.ActivationCodeHash(code)
	if err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.codes[hash] = "valid"
}

func stateOf(t *testing.T, storage Storage) *savedState {
	t.Helper()
	stored, err := storage.Read(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	saved, err := decodeState(stored.Data, testProduct)
	if err != nil {
		t.Fatal(err)
	}
	return saved
}

func wantCode(t *testing.T, err error, want ErrorCode) {
	t.Helper()
	if codeOf(err) != want {
		t.Fatalf("got %v, want %s", err, want)
	}
}

func wantNoFiles(t *testing.T, dir string) {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Fatalf("files left behind: %v", entries)
	}
}

func TestATrialIsRequestedApprovedAndClaimed(t *testing.T) {
	server := newTestServer(t)
	storage := MemoryStorage()
	cfg := server.config(storage)
	server.trialOffer = `{"available":false,"days":null,"url":null}`
	link, err := TrialURL(cfg, TrialOptions{ReturnURL: testReturnURL})
	if err != nil || link != "" {
		t.Fatalf("no trial offered: %q %v", link, err)
	}
	server.offerTrial()
	wantCode(t, func() error { _, err := TrialURL(cfg, TrialOptions{ReturnURL: "http://panel.acme.test"}); return err }(), CodeInvalidConfig)
	link, err = TrialURL(cfg, TrialOptions{ReturnURL: testReturnURL, Email: "ada@acme.test"})
	if err != nil || !strings.HasPrefix(link, server.url+"/acme/trial#id=trq_") || len(link) >= 2083 {
		t.Fatalf("link %q %v", link, err)
	}
	_, err = ClaimTrial(context.Background(), cfg)
	wantCode(t, err, "trial_pending")
	var failure *Error
	if !errors.As(err, &failure) || failure.Status != http.StatusNotFound {
		t.Fatalf("trial_pending keeps its status: %v", err)
	}
	server.approveTrial(t, link)
	license, err := ClaimTrial(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(license.Close)
	if license.State() != StateValid {
		t.Fatalf("state %s", license.State())
	}
	if saved := stateOf(t, storage); saved.TrialNonce != "" || saved.ActivationID == "" {
		t.Fatalf("saved %+v", saved)
	}
	if err := license.Refresh(context.Background(), "manual"); err != nil || license.State() != StateValid {
		t.Fatalf("refresh %v", err)
	}
	_, err = ClaimTrial(context.Background(), cfg)
	wantCode(t, err, CodeInvalidConfig)
}

func TestATrialLinkOutsideTheStoreOfTheOfferIsAServerError(t *testing.T) {
	server := newTestServer(t)
	storage := MemoryStorage()
	cfg := server.config(storage)
	server.trialOffer = `{"available":true,"days":14,"url":"https://store.other.example/acme/trial"}`
	link, err := TrialURL(cfg, TrialOptions{ReturnURL: testReturnURL})
	wantCode(t, err, CodeServerError)
	if link != "" {
		t.Fatalf("link %q", link)
	}
	if saved := stateOf(t, storage); saved.TrialNonce != "" {
		t.Fatalf("nonce kept: %+v", saved)
	}
}

func TestAClaimSignedByAnotherInstanceIsStillPending(t *testing.T) {
	server := newTestServer(t)
	server.offerTrial()
	storage := MemoryStorage()
	link, err := TrialURL(server.config(storage), TrialOptions{ReturnURL: testReturnURL})
	if err != nil {
		t.Fatal(err)
	}
	server.approveTrial(t, link)
	other := MemoryStorage()
	first, err := Load(context.Background(), server.config(other))
	if err != nil {
		t.Fatal(err)
	}
	first.Close()
	saved := stateOf(t, other)
	saved.TrialNonce = stateOf(t, storage).TrialNonce
	data, _ := encodeState(saved)
	_ = other.Write(context.Background(), &Stored{Version: 9, Data: data})
	_, err = ClaimTrial(context.Background(), server.config(other))
	wantCode(t, err, "trial_pending")
}

func TestAnActivationCodeActivatesWithoutTheKeyAndOnlyOnce(t *testing.T) {
	server := newTestServer(t)
	ctx := context.Background()
	server.issueCode(t, "AB7K9QZX")
	storage := MemoryStorage()
	_, err := RedeemActivationCode(ctx, server.config(MemoryStorage()), "ZZZZ-ZZZZ")
	wantCode(t, err, "activation_code_invalid")
	license, err := RedeemActivationCode(ctx, server.config(storage), " ab7k-9qzx ")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(license.Close)
	if license.State() != StateValid || stateOf(t, storage).Lkh != "" {
		t.Fatalf("state %s", license.State())
	}
	if strings.Contains(strings.Join(server.bodies[routeRedeemCode], ""), testLicenseKey) {
		t.Fatal("the key never travels with a code")
	}
	_, err = RedeemActivationCode(ctx, server.config(MemoryStorage()), "AB7K-9QZX")
	wantCode(t, err, "activation_code_invalid")
	var failure *Error
	if !errors.As(err, &failure) || failure.Status != http.StatusUnprocessableEntity {
		t.Fatalf("status %v", err)
	}
}

func TestAnEmptyCodeOrAMissingServerIsInvalidConfigWithoutARequest(t *testing.T) {
	server := newTestServer(t)
	ctx := context.Background()
	_, err := RedeemActivationCode(ctx, server.config(MemoryStorage()), " - ")
	wantCode(t, err, CodeInvalidConfig)
	offline := server.config(MemoryStorage())
	offline.Server = ""
	_, err = RedeemActivationCode(ctx, offline, "AB7K9QZX")
	wantCode(t, err, CodeInvalidConfig)
	if server.count(routeRedeemCode) != 0 {
		t.Fatal("no request is sent")
	}
}

func TestWithoutRootsTheSalesFunctionsRefuseBeforeTheNetwork(t *testing.T) {
	server := newTestServer(t)
	ctx := context.Background()
	cfg := server.config(MemoryStorage())
	cfg.PublicKeys = []string{""}
	link, err := TrialURL(cfg, TrialOptions{ReturnURL: testReturnURL})
	if err != nil || link != "" {
		t.Fatalf("link %q %v", link, err)
	}
	_, err = ClaimTrial(ctx, cfg)
	wantCode(t, err, CodeInvalidConfig)
	_, err = RedeemActivationCode(ctx, cfg, "AB7K9QZX")
	wantCode(t, err, CodeInvalidConfig)
}

func TestSetServerMovesTheActivationsOfTheInstallation(t *testing.T) {
	server := newTestServer(t)
	ctx := context.Background()
	storage := MemoryStorage()
	cfg := server.config(storage)
	cfg.Server = "https://licenses.old.test"
	license, err := Load(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(license.Close)
	if err := license.SetServer(ctx, server.url+"/"); err != nil {
		t.Fatal(err)
	}
	if err := license.Activate(ctx, testLicenseKey); err != nil || license.State() != StateValid {
		t.Fatalf("activate %v", err)
	}
	wantCode(t, license.SetServer(ctx, "ftp://licenses.example.com"), CodeInvalidConfig)
}

func checked(t *testing.T, license *License, channel string) *Update {
	t.Helper()
	update, err := license.CheckUpdate(context.Background(), testSlug, channel)
	if err != nil {
		t.Fatal(err)
	}
	return update
}

func TestCheckUpdateVerifiesAndSavesNothingUntilTheInstall(t *testing.T) {
	server := newTestServer(t)
	storage := MemoryStorage()
	license := server.activated(t, server.config(storage))
	if update := checked(t, license, ""); update != nil {
		t.Fatalf("no release yet: %+v", update)
	}
	server.publish(t, releaseInput{files: map[string]string{testPackage: "binary"}})
	before, _ := storage.Read(context.Background())
	update := checked(t, license, "")
	if update == nil || update.Name != testSlug || update.Channel != "stable" || update.Files[0].Path != testPackage || update.Files[0].Size != 6 {
		t.Fatalf("update %+v", update)
	}
	if !update.Published.Equal(time.Unix(testStart, 0)) {
		t.Fatalf("published %s", update.Published)
	}
	after, _ := storage.Read(context.Background())
	if *before != *after {
		t.Fatal("a query saves nothing")
	}
}

func TestDownloadWritesInsideTheDirectoryAndSavesTheRollbackState(t *testing.T) {
	server := newTestServer(t)
	storage := MemoryStorage()
	license := server.activated(t, server.config(storage))
	dst := t.TempDir()
	nested := "bin/linux/acme"
	server.publish(t, releaseInput{files: map[string]string{nested: strings.Repeat("x", 4096)}})
	checked(t, license, "")
	if err := license.Download(context.Background(), nested, dst); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(dst, nested))
	if err != nil || len(data) != 4096 {
		t.Fatalf("file %d %v", len(data), err)
	}
	saved := stateOf(t, storage)
	if saved.Memory.MaxPubByChannelName["stable/cli"] != testStart || saved.UpdateChannel != "stable" {
		t.Fatalf("saved %+v", saved.Memory)
	}
	if update := checked(t, license, ""); update != nil {
		t.Fatalf("installed release is no update: %+v", update)
	}
}

func TestWithdrawingAndOlderManifestsAreNoUpdate(t *testing.T) {
	server := newTestServer(t)
	license := server.activated(t, server.config(MemoryStorage()))
	dst := t.TempDir()
	files := map[string]string{testPackage: "c"}
	first := "art_01JC0B8Y2N4X8Z3D5F6G7H8J9K"
	server.publish(t, releaseInput{sub: first, pub: testStart - 10, files: files})
	checked(t, license, "")
	if err := license.Download(context.Background(), testPackage, dst); err != nil {
		t.Fatal(err)
	}
	server.publish(t, releaseInput{sub: first, pub: testStart - 10, iat: testStart - 3600, files: files})
	if update := checked(t, license, ""); update != nil {
		t.Fatal("an older signature of the installed release is no update")
	}
	newest := server.publish(t, releaseInput{pub: testStart - 5, files: files})
	if update := checked(t, license, ""); update == nil {
		t.Fatal("a newer release is an update")
	}
	if err := license.Download(context.Background(), testPackage, dst); err != nil {
		t.Fatal(err)
	}
	server.withdraw(newest)
	server.publish(t, releaseInput{pub: testStart - 8, files: files})
	if update := checked(t, license, ""); update != nil {
		t.Fatal("a release older than the installed one is no update, never an error")
	}
}

func TestTwoArtifactsOfAChannelNeverBlockEachOther(t *testing.T) {
	server := newTestServer(t)
	storage := MemoryStorage()
	license := server.activated(t, server.config(storage))
	ctx := context.Background()
	dst := t.TempDir()
	server.publish(t, releaseInput{slug: "server", pub: testStart - 2, files: map[string]string{"server.bin": "s"}})
	server.publish(t, releaseInput{pub: testStart - 20, files: map[string]string{testPackage: "c"}})
	if _, err := license.CheckUpdate(ctx, "server", ""); err != nil {
		t.Fatal(err)
	}
	if err := license.Download(ctx, "server.bin", dst); err != nil {
		t.Fatal(err)
	}
	if update := checked(t, license, ""); update == nil {
		t.Fatal("the other artifact still updates")
	}
	if err := license.Download(ctx, testPackage, dst); err != nil {
		t.Fatal(err)
	}
	pubs := stateOf(t, storage).Memory.MaxPubByChannelName
	if pubs["stable/server"] != testStart-2 || pubs["stable/cli"] != testStart-20 {
		t.Fatalf("pubs %v", pubs)
	}
}

func TestTheChannelIsFixedByTheFirstInstall(t *testing.T) {
	server := newTestServer(t)
	storage := MemoryStorage()
	license := server.activated(t, server.config(storage))
	ctx := context.Background()
	files := map[string]string{testPackage: "c"}
	server.publish(t, releaseInput{channel: "beta", pub: testStart - 1, files: files})
	if update := checked(t, license, "beta"); update == nil || update.Channel != "beta" {
		t.Fatalf("update %+v", update)
	}
	if err := license.Download(ctx, testPackage, t.TempDir()); err != nil {
		t.Fatal(err)
	}
	_, err := license.CheckUpdate(ctx, testSlug, "stable")
	wantCode(t, err, CodeInvalidConfig)
	server.publish(t, releaseInput{channel: "beta", pub: testStart + 1, files: files})
	if update := checked(t, license, ""); update == nil || update.Channel != "beta" {
		t.Fatalf("the pinned channel is asked: %+v", update)
	}
	if err := license.Deactivate(ctx); err != nil {
		t.Fatal(err)
	}
	if stateOf(t, storage).UpdateChannel != "beta" {
		t.Fatal("the channel outlives the license")
	}
}

func TestAManifestOfAnotherArtifactOrChannelIsRefusedAsStale(t *testing.T) {
	server := newTestServer(t)
	license := server.activated(t, server.config(MemoryStorage()))
	ctx := context.Background()
	release := server.publish(t, releaseInput{slug: "server", files: map[string]string{"s.bin": "s"}})
	release.slug = testSlug
	if _, err := license.CheckUpdate(ctx, testSlug, ""); !isStale(err) {
		t.Fatalf("another artifact: %v", err)
	}
	release.slug, release.channel = "server", "beta"
	if _, err := license.CheckUpdate(ctx, "server", "beta"); !isStale(err) {
		t.Fatalf("another channel: %v", err)
	}
}

func TestAnExpiredOrAlteredManifestIsAnError(t *testing.T) {
	server := newTestServer(t)
	license := server.activated(t, server.config(MemoryStorage()))
	ctx := context.Background()
	server.publish(t, releaseInput{exp: testStart + 60, files: map[string]string{testPackage: "c"}})
	server.clock.advance(2 * testDay)
	_, err := license.CheckUpdate(ctx, testSlug, "")
	wantCode(t, err, CodeArtifactManifestExpired)
	release := server.publish(t, releaseInput{files: map[string]string{testPackage: "c"}})
	tampered := len(release.manifest) - 20
	replacement := "A"
	if release.manifest[tampered] == 'A' {
		replacement = "B"
	}
	release.manifest = release.manifest[:tampered] + replacement + release.manifest[tampered+1:]
	_, err = license.CheckUpdate(ctx, testSlug, "")
	wantCode(t, err, CodeInvalidDocument)
}

func TestALicenseAndARecognizedActivationAreNeeded(t *testing.T) {
	server := newTestServer(t)
	ctx := context.Background()
	unlicensed, err := Load(ctx, server.config(MemoryStorage()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(unlicensed.Close)
	_, err = unlicensed.CheckUpdate(ctx, testSlug, "")
	wantCode(t, err, CodeInvalidLicenseKey)
	license := server.activated(t, server.config(MemoryStorage()))
	server.mu.Lock()
	clear(server.activations)
	server.mu.Unlock()
	_, err = license.CheckUpdate(ctx, testSlug, "")
	wantCode(t, err, codeActivationNotFound)
}

func TestAChangedByteIsAnIntegrityFailureAndLeavesNoFile(t *testing.T) {
	server := newTestServer(t)
	storage := MemoryStorage()
	license := server.activated(t, server.config(storage))
	ctx := context.Background()
	dst := t.TempDir()
	release := server.publish(t, releaseInput{files: map[string]string{testPackage: "the original binary"}})
	checked(t, license, "")
	for name, change := range map[string]func(content []byte) []byte{
		"changed": func(content []byte) []byte {
			altered := []byte(strings.Clone(string(content)))
			altered[3] ^= 1
			return altered
		},
		"longer":  func(content []byte) []byte { return append(content[:len(content):len(content)], 'x') },
		"shorter": func(content []byte) []byte { return content[:3] },
	} {
		original := release.files[0].content
		server.tamper(release, change)
		wantCode(t, license.Download(ctx, testPackage, dst), CodeArtifactIntegrityFailed)
		wantNoFiles(t, dst)
		server.tamper(release, func([]byte) []byte { return original })
		if saved := stateOf(t, storage); len(saved.Memory.MaxPubByChannelName) != 0 || saved.UpdateChannel != "" {
			t.Fatalf("%s: nothing is saved: %+v", name, saved.Memory)
		}
	}
}

func TestAFailedDownloadKeepsThePreviousFile(t *testing.T) {
	server := newTestServer(t)
	license := server.activated(t, server.config(MemoryStorage()))
	dst := t.TempDir()
	path := filepath.Join(dst, testPackage)
	_ = os.WriteFile(path, []byte("previous"), 0o644)
	release := server.publish(t, releaseInput{files: map[string]string{testPackage: "new"}})
	server.tamper(release, func([]byte) []byte { return []byte("bad") })
	checked(t, license, "")
	wantCode(t, license.Download(context.Background(), testPackage, dst), CodeArtifactIntegrityFailed)
	if data, _ := os.ReadFile(path); string(data) != "previous" {
		t.Fatalf("file %q", data)
	}
}

func TestALinkOutOfTheDestinationIsRefused(t *testing.T) {
	server := newTestServer(t)
	license := server.activated(t, server.config(MemoryStorage()))
	base := t.TempDir()
	outside, dst := filepath.Join(base, "outside"), filepath.Join(base, "target")
	_ = os.Mkdir(outside, 0o755)
	_ = os.Mkdir(dst, 0o755)
	if err := os.Symlink(outside, filepath.Join(dst, "bin")); err != nil {
		t.Fatal(err)
	}
	server.publish(t, releaseInput{files: map[string]string{"bin/acme": "x"}})
	checked(t, license, "")
	wantCode(t, license.Download(context.Background(), "bin/acme", dst), CodeInvalidConfig)
	wantNoFiles(t, outside)
}

func TestALinkAtTheFinalPathIsReplacedAndNeverFollowed(t *testing.T) {
	server := newTestServer(t)
	license := server.activated(t, server.config(MemoryStorage()))
	base := t.TempDir()
	outside, dst := filepath.Join(base, "outside.txt"), filepath.Join(base, "target")
	_ = os.WriteFile(outside, []byte("safe"), 0o644)
	_ = os.Mkdir(dst, 0o755)
	if err := os.Symlink(outside, filepath.Join(dst, testPackage)); err != nil {
		t.Fatal(err)
	}
	server.publish(t, releaseInput{files: map[string]string{testPackage: "new"}})
	checked(t, license, "")
	if err := license.Download(context.Background(), testPackage, dst); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(outside); string(data) != "safe" {
		t.Fatalf("followed the link: %q", data)
	}
	if info, err := os.Lstat(filepath.Join(dst, testPackage)); err != nil || info.Mode()&os.ModeSymlink != 0 {
		t.Fatalf("still a link: %v", err)
	}
}

func TestDownloadNeedsACheckedUpdateAndAFileOfItsManifest(t *testing.T) {
	server := newTestServer(t)
	license := server.activated(t, server.config(MemoryStorage()))
	ctx := context.Background()
	dst := t.TempDir()
	wantCode(t, license.Download(ctx, testPackage, dst), CodeInvalidConfig)
	server.publish(t, releaseInput{files: map[string]string{testPackage: "c"}})
	checked(t, license, "")
	wantCode(t, license.Download(ctx, "../escape", dst), CodeInvalidConfig)
	wantCode(t, license.Download(ctx, testPackage, ""), CodeInvalidConfig)
	if server.count(artifactsRoute+nextTestID("arf_", 0)+downloadSuffix) != 1 {
		t.Fatal("only the empty destination asked for a URL")
	}
}

func TestAPlainHTTPOrRedirectedURLIsNeverFollowed(t *testing.T) {
	server := newTestServer(t)
	license := server.activated(t, server.config(MemoryStorage()))
	ctx := context.Background()
	dst := t.TempDir()
	server.publish(t, releaseInput{files: map[string]string{testPackage: "c"}})
	checked(t, license, "")
	server.downloadURL = "http://files.acme.test/x?sig=1"
	wantCode(t, license.Download(ctx, testPackage, dst), CodeServerError)
	server.downloadURL = server.url + "/signed-files/redirect"
	err := license.Download(ctx, testPackage, dst)
	wantCode(t, err, CodeServerError)
	wantNoFiles(t, dst)
}

func TestAReleaseOlderThanOneInstalledMeanwhileIsRefusedAtTheInstall(t *testing.T) {
	server := newTestServer(t)
	storage := MemoryStorage()
	license := server.activated(t, server.config(storage))
	ctx := context.Background()
	dst := t.TempDir()
	server.publish(t, releaseInput{pub: testStart - 200, files: map[string]string{testPackage: "c"}})
	checked(t, license, "")
	saved := stateOf(t, storage)
	saved.Memory.MaxPubByChannelName = map[string]int64{"stable/cli": testStart - 150}
	data, _ := encodeState(saved)
	_ = storage.Write(ctx, &Stored{Version: 90, Data: data})
	if err := license.Reload(ctx); err != nil {
		t.Fatal(err)
	}
	err := license.Download(ctx, testPackage, dst)
	if !isStale(err) {
		t.Fatalf("got %v", err)
	}
	wantNoFiles(t, dst)
}

func TestArtifactNotLicensedCarriesMissingAndUpgradeURL(t *testing.T) {
	problem := func(upgradeURL any) reply {
		body, _ := json.Marshal(map[string]any{
			"code": "artifact_not_licensed", "message": "m", "nextStep": "n",
			"docUrl": docURLBase + "artifact_not_licensed", "missing": "plan", "upgradeUrl": upgradeURL,
		})
		return reply{status: http.StatusForbidden, body: body}
	}
	var known *Error
	if !errors.As(rejection(problem("https://acme.test/upgrade")), &known) {
		t.Fatal("not an *Error")
	}
	if string(known.Code) != artifactNotLicensed || known.Status != http.StatusForbidden || known.Missing != "plan" ||
		known.UpgradeURL != "https://acme.test/upgrade" {
		t.Fatalf("error %+v", known)
	}
	if !errors.As(rejection(problem(nil)), &known) || known.Missing != "plan" || known.UpgradeURL != "" {
		t.Fatalf("without upgradeUrl %+v", known)
	}
}
