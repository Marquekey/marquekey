package marquekey

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"marquekey.com/go/format"
)

func waitFor(t *testing.T, condition func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !condition() {
		if time.Now().After(deadline) {
			t.Fatal("timed out")
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func savedOf(t *testing.T, storage Storage) map[string]any {
	t.Helper()
	record, err := storage.Read(context.Background())
	if err != nil || record == nil {
		t.Fatalf("stored %v %v", record, err)
	}
	var saved map[string]any
	if err := json.Unmarshal([]byte(record.Data), &saved); err != nil {
		t.Fatal(err)
	}
	return saved
}

func TestActivateStoresAVerifiedDocumentAndARestartNeedsNoNetwork(t *testing.T) {
	server := newTestServer(t)
	storage := MemoryStorage()
	license := server.activated(t, server.config(storage))
	seats, isLimited := license.Limit("seats")
	if license.State() != StateValid || !license.Has("sso") || license.Has("sso.scim") || seats != 25 || !isLimited {
		t.Fatalf("state %s seats %d", license.State(), seats)
	}
	if _, isLimited := license.Limit("projects"); isLimited {
		t.Fatal("a limit the document does not name is unlimited")
	}
	var meta struct {
		Regions []string `json:"regions"`
	}
	if err := license.Metadata(&meta); err != nil || strings.Join(meta.Regions, ",") != "us,eu" {
		t.Fatalf("metadata %v %v", meta, err)
	}
	server.setDown(true)
	restarted, err := Load(context.Background(), server.config(storage))
	if err != nil || restarted.State() != StateValid || savedOf(t, storage)["identity"] == nil {
		t.Fatalf("restart %v %v", restarted, err)
	}
	if err := restarted.Activate(context.Background(), testLicenseKey); err != nil {
		t.Fatalf("the same key on a usable license must not call the server: %v", err)
	}
}

func TestAnEmptyOrBlankKeyIsInvalidLicenseKeyWithoutARequest(t *testing.T) {
	server := newTestServer(t)
	license, err := Load(context.Background(), server.config(MemoryStorage()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(license.Close)
	for _, key := range []string{"", "   "} {
		wantCode(t, license.Activate(context.Background(), key), CodeInvalidLicenseKey)
	}
	if server.count("activate") != 0 || license.State() != StateUnlicensed {
		t.Fatalf("activate requests %d state %s", server.count("activate"), license.State())
	}
}

func TestRequireCarriesTheUpgradeURL(t *testing.T) {
	server := newTestServer(t)
	cfg := server.config(MemoryStorage())
	cfg.UpgradeURL = "https://acme.test/upgrade"
	license := server.activated(t, cfg)
	if err := license.Require("sso"); err != nil {
		t.Fatal(err)
	}
	var missing *FeatureNotLicensedError
	if err := license.Require("sso.scim"); !errors.As(err, &missing) || missing.UpgradeURL != cfg.UpgradeURL || missing.Feature != "sso.scim" {
		t.Fatalf("require %v", err)
	}
}

const testLinks = `{"schema":"publicLinks.v1","storeUrl":null,"portalUrl":null,"buyUrl":"https://store.acme.test/prod/buy","trialUrl":null,"salesContactUrl":"https://store.acme.test/prod/contact","supportUrl":null,"trialDays":null,"upgradeUrls":{"audit":"https://store.acme.test/prod/buy?feature=audit","bad":"javascript:alert(1)"}}`

func TestUpgradeURLPrefersTheServerLinksOverTheConfigured(t *testing.T) {
	server := newTestServer(t)
	server.setLinks(testLinks)
	storage := MemoryStorage()
	cfg := server.config(storage)
	cfg.UpgradeURL = "https://acme.test/upgrade"
	license := server.activated(t, cfg)
	if got := license.UpgradeURL("audit"); got != "https://store.acme.test/prod/buy?feature=audit" {
		t.Fatalf("feature link %q", got)
	}
	if got := license.UpgradeURL("sso.scim"); got != "https://store.acme.test/prod/contact" {
		t.Fatalf("contact sales %q", got)
	}
	if got := license.UpgradeURL("bad"); got != "https://store.acme.test/prod/contact" {
		t.Fatalf("unsafe link %q", got)
	}
	if got := license.UpgradeURL(""); got != "https://store.acme.test/prod/buy" {
		t.Fatalf("generic %q", got)
	}
	var missing *FeatureNotLicensedError
	if err := license.Require("sso.scim"); !errors.As(err, &missing) || missing.UpgradeURL != "https://store.acme.test/prod/contact" {
		t.Fatalf("require %v", err)
	}
	server.setDown(true)
	restarted, err := Load(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(restarted.Close)
	if got := restarted.UpgradeURL("audit"); got != "https://store.acme.test/prod/buy?feature=audit" {
		t.Fatalf("stored link %q", got)
	}
}

func TestUpgradeURLFallsBackToTheConfiguredWithoutServerLinks(t *testing.T) {
	server := newTestServer(t)
	cfg := server.config(MemoryStorage())
	cfg.UpgradeURL = "https://acme.test/upgrade"
	license := server.activated(t, cfg)
	if got := license.UpgradeURL("sso.scim"); got != cfg.UpgradeURL {
		t.Fatalf("fallback %q", got)
	}
	server.setLinks(`{"schema":"other"}`)
	server.clock.advance(testDay)
	_ = license.Refresh(context.Background(), "manual")
	if got := license.UpgradeURL("sso.scim"); got != cfg.UpgradeURL {
		t.Fatalf("invalid answer %q", got)
	}
}

func TestUpgradeURLUsesTheBrandingContactWhenNoLinksAreSaved(t *testing.T) {
	server := newTestServer(t)
	server.setBranding(`{"schema":"branding.v1","links":{"salesContactUrl":"https://store.acme.test/prod/contact"}}`)
	storage := MemoryStorage()
	cfg := server.config(storage)
	cfg.UpgradeURL = "https://acme.test/upgrade"
	license := server.activated(t, cfg)
	server.mu.Lock()
	asked := server.calls[publicProductsPath+testProduct+"/branding"] + server.calls[publicLinksPath]
	server.mu.Unlock()
	if asked < 2 {
		t.Fatalf("the product id was not sent: %d", asked)
	}
	if got := license.UpgradeURL("sso.scim"); got != "https://store.acme.test/prod/contact" {
		t.Fatalf("feature %q", got)
	}
	if got := license.UpgradeURL(""); got != "https://store.acme.test/prod/contact" {
		t.Fatalf("generic %q", got)
	}
	server.setDown(true)
	restarted, err := Load(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(restarted.Close)
	if got := restarted.UpgradeURL("sso.scim"); got != "https://store.acme.test/prod/contact" {
		t.Fatalf("stored %q", got)
	}
}

func TestUpgradeURLIgnoresInheritedFeatureNames(t *testing.T) {
	server := newTestServer(t)
	server.setLinks(testLinks)
	cfg := server.config(MemoryStorage())
	cfg.UpgradeURL = "https://acme.test/upgrade"
	license := server.activated(t, cfg)
	if got := license.UpgradeURL("constructor"); got != "https://store.acme.test/prod/contact" {
		t.Fatalf("constructor %q", got)
	}
}

func TestServerDownKeepsTheDocumentAndEntersGrace(t *testing.T) {
	server := newTestServer(t)
	license := server.activated(t, server.config(MemoryStorage()))
	server.setDown(true)
	server.clock.advance(testLife)
	if err := license.Refresh(context.Background(), "manual"); codeOf(err) != "service_unavailable" {
		t.Fatalf("refresh %v", err)
	}
	if license.State() != StateGrace || !license.Has("sso") {
		t.Fatalf("state %s", license.State())
	}
	server.clock.advance(testGrace)
	if license.State() != StateExpired || license.Reason() != string(CodeLicenseExpired) || license.Has("sso") {
		t.Fatalf("state %s %s", license.State(), license.Reason())
	}
	server.setDown(false)
	server.clock.advance(refreshBackoffSeconds)
	if err := license.Refresh(context.Background(), "manual"); err != nil || license.State() != StateValid {
		t.Fatalf("recovery %v %s", err, license.State())
	}
}

func TestAClockMovedBackIsClockRollback(t *testing.T) {
	server := newTestServer(t)
	license := server.activated(t, server.config(MemoryStorage()))
	server.clock.advance(-2 * testDay)
	if license.State() != StateExpired || license.Reason() != string(CodeClockRollback) {
		t.Fatalf("state %s %s", license.State(), license.Reason())
	}
	server.clock.advance(2 * testDay)
	if license.State() != StateValid {
		t.Fatalf("state %s", license.State())
	}
}

func TestRedirectsAndOversizedAnswersAreServerErrors(t *testing.T) {
	for name, handler := range map[string]http.HandlerFunc{
		"redirect": func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Location", "https://elsewhere.example.com")
			w.WriteHeader(http.StatusFound)
		},
		"declared oversized": func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte(strings.Repeat("x", refreshResponseBytes+1)))
		},
		"streamed oversized": func(w http.ResponseWriter, r *http.Request) {
			for range 9 {
				_, _ = w.Write([]byte(strings.Repeat("x", 64<<10)))
				w.(http.Flusher).Flush()
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			server := httptest.NewServer(handler)
			defer server.Close()
			_, err := send(context.Background(), http.MethodGet, server.URL, nil, nil, destination{src: server.URL, timeout: requestTimeout})
			if codeOf(err) != CodeServerError {
				t.Fatalf("send %v", err)
			}
		})
	}
}

func TestBackgroundRefreshAndHeartbeatUnderConcurrentReads(t *testing.T) {
	server := newTestServer(t)
	server.renewAfter, server.changed = 0, true
	cfg := server.config(MemoryStorage())
	cfg.AutoRefresh = true
	license, err := Load(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer license.Close()
	var changes sync.WaitGroup
	changes.Add(1)
	var once sync.Once
	license.OnChange(func(next *License) { once.Do(changes.Done) })
	license.ReportUsage(map[string]int64{"seats": 3, "negative": -1})
	stop := make(chan struct{})
	var readers sync.WaitGroup
	for range 4 {
		readers.Add(1)
		go func() {
			defer readers.Done()
			for {
				select {
				case <-stop:
					return
				default:
					_ = license.Has("sso")
					_, _ = license.Limit("seats")
					_ = license.State()
				}
			}
		}()
	}
	if err := license.Activate(context.Background(), testLicenseKey); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return server.count(routeHeartbeat) >= 1 && server.count(routeRefresh) >= 1 })
	close(stop)
	readers.Wait()
	changes.Wait()
	license.Close()
	server.mu.Lock()
	heartbeat := server.bodies[routeHeartbeat][0]
	server.mu.Unlock()
	if heartbeat != `{"usage":{"seats":3}}` {
		t.Fatalf("heartbeat body %s", heartbeat)
	}
	if license.State() != StateValid {
		t.Fatalf("state %s", license.State())
	}
}

func TestOnChangeHandsAnImmutableSnapshot(t *testing.T) {
	server := newTestServer(t)
	license, err := Load(context.Background(), server.config(MemoryStorage()))
	if err != nil {
		t.Fatal(err)
	}
	var snapshots []*License
	cancel := license.OnChange(func(next *License) { snapshots = append(snapshots, next) })
	if err := license.Activate(context.Background(), testLicenseKey); err != nil {
		t.Fatal(err)
	}
	if err := license.Deactivate(context.Background()); err != nil {
		t.Fatal(err)
	}
	cancel()
	if err := license.Activate(context.Background(), testLicenseKey); err != nil {
		t.Fatal(err)
	}
	if len(snapshots) != 2 || snapshots[0].State() != StateValid || !snapshots[0].Has("sso") || snapshots[1].State() != StateUnlicensed {
		t.Fatalf("snapshots %d", len(snapshots))
	}
	if license.State() != StateValid {
		t.Fatalf("live handle %s", license.State())
	}
}

func TestFileStorageIsPrivateAndDefaultsToTheWorkingDirectory(t *testing.T) {
	server := newTestServer(t)
	t.Chdir(t.TempDir())
	cfg := server.config(nil)
	license := server.activated(t, cfg)
	path := filepath.Join(defaultDir, testProduct, storageFileName)
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("stat %v %v", info, err)
	}
	directory, _ := os.Stat(filepath.Join(defaultDir, testProduct))
	if directory.Mode().Perm() != 0o700 {
		t.Fatalf("directory mode %v", directory.Mode())
	}
	license.Close()
	if err := os.WriteFile(path, []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(context.Background(), cfg); codeOf(err) != CodeInvalidConfig {
		t.Fatalf("an unreadable file must fail load: %v", err)
	}
}

func TestAStorageOfAnotherProductFailsLoad(t *testing.T) {
	server := newTestServer(t)
	storage := MemoryStorage()
	if _, err := Load(context.Background(), server.config(storage)); err != nil {
		t.Fatal(err)
	}
	cfg := server.config(storage)
	cfg.Product = "prod_other"
	if _, err := Load(context.Background(), cfg); codeOf(err) != CodeInvalidConfig {
		t.Fatalf("load %v", err)
	}
}

type refusingStorage struct {
	Storage
}

func (refusingStorage) CompareAndSet(ctx context.Context, prev, next *Stored) (bool, error) {
	return false, nil
}

func TestARestoredCopyLeavesPausedOnceTheVendorAcceptsItsEpoch(t *testing.T) {
	server := newTestServer(t)
	storage := MemoryStorage()
	license := server.activated(t, server.config(storage))
	ctx := context.Background()
	if err := license.MarkRestored(ctx); err != nil {
		t.Fatal(err)
	}
	if err := license.Refresh(ctx, "manual"); codeOf(err) != CodeTakeoverRequired || license.State() != StatePaused {
		t.Fatalf("before the panel accepts it: %v %s", err, license.State())
	}
	server.acceptEpoch(1)
	server.clock.advance(60)
	if err := license.Refresh(ctx, "manual"); err != nil {
		t.Fatal(err)
	}
	got := []string{string(license.State()), license.Reason(), license.ServerStatus(), license.ServerReason()}
	if !slices.Equal(got, []string{"valid", "", "active", ""}) {
		t.Fatalf("after the panel accepts it: %v", got)
	}
	if saved := savedOf(t, storage); saved["paused"] != nil {
		t.Fatalf("paused is still saved: %v", saved)
	}
	if server.count(routeActivate) != 1 {
		t.Fatalf("the SDK activated again: %d", server.count(routeActivate))
	}
}

func TestReplicasOnOneCASStorageShareOneIdentityAndNeverLoop(t *testing.T) {
	server := newTestServer(t)
	storage := MemoryStorage()
	first := server.activated(t, server.config(storage))
	second, err := Load(context.Background(), server.config(storage))
	if err != nil || second.State() != StateValid {
		t.Fatalf("second replica %v", err)
	}
	if err := first.MarkRestored(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := second.SetServer(context.Background(), server.url); err != nil {
		t.Fatal(err)
	}
	if saved := savedOf(t, storage); saved["paused"] != true || saved["server"] != server.url {
		t.Fatalf("a stale replica overwrote the newer state: %v", saved)
	}
	refusing := refusingStorage{Storage: MemoryStorage()}
	if _, err := Load(context.Background(), server.config(refusing)); codeOf(err) != CodeInvalidConfig {
		t.Fatalf("refusing storage %v", err)
	}
}

func TestInvalidConfigurationNamesTheField(t *testing.T) {
	server := newTestServer(t)
	live := strings.Replace(server.publicKey, "mk_pub_test_", "mk_pub_live_", 1)
	cases := map[string]Config{
		"Product":        {PublicKeys: []string{server.publicKey}},
		"PublicKeys":     {Product: testProduct, PublicKeys: []string{server.publicKey, live}},
		"RevokedIssuers": {Product: testProduct, PublicKeys: []string{server.publicKey}, RevokedIssuers: []string{"nope"}},
		"Server":         {Product: testProduct, PublicKeys: []string{server.publicKey}, Server: "http://example.com"},
	}
	for field, cfg := range cases {
		cfg.Storage = MemoryStorage()
		var failure *Error
		if _, err := Load(context.Background(), cfg); !errors.As(err, &failure) || failure.Code != CodeInvalidConfig || failure.Cause != field {
			t.Errorf("%s: %v", field, err)
		}
	}
	var zero License
	if zero.State() != StateUnlicensed || codeOf(zero.Refresh(context.Background(), "manual")) != CodeInvalidConfig {
		t.Fatal("a zero License is unlicensed")
	}
}

func TestEmptyPublicKeysLoadUnlicensedAndRefuseTheOperationsThatNeedARoot(t *testing.T) {
	server := newTestServer(t)
	storage := MemoryStorage()
	server.activated(t, server.config(storage))
	calls := func() int {
		server.mu.Lock()
		defer server.mu.Unlock()
		total := 0
		for _, count := range server.calls {
			total += count
		}
		return total
	}
	before := calls()
	ctx := context.Background()
	for _, keys := range [][]string{nil, {}, {""}, {"", ""}} {
		cfg := server.config(storage)
		cfg.PublicKeys = keys
		license, err := Load(ctx, cfg)
		if err != nil {
			t.Fatalf("%q: %v", keys, err)
		}
		t.Cleanup(license.Close)
		if license.State() != StateUnlicensed || license.Reason() != "" || license.Has("sso") {
			t.Fatalf("%q: %s %s", keys, license.State(), license.Reason())
		}
		_, offlineErr := license.OfflineRequest("activation")
		for name, err := range map[string]error{
			"Activate":        license.Activate(ctx, testLicenseKey),
			"ConfirmTakeover": license.ConfirmTakeover(ctx),
			"OfflineRequest":  offlineErr,
			"InstallBundle":   license.InstallBundle("mkb1~not-a-bundle"),
		} {
			var failure *Error
			if !errors.As(err, &failure) || failure.Code != CodeInvalidConfig || failure.Cause != "PublicKeys" {
				t.Fatalf("%q %s: %v", keys, name, err)
			}
		}
		if err := license.Refresh(ctx, "manual"); err != nil || license.State() != StateUnlicensed {
			t.Fatalf("%q refresh: %v", keys, err)
		}
	}
	if calls() != before {
		t.Fatal("an SDK without public keys called the server")
	}
	cfg := server.config(storage)
	cfg.PublicKeys = []string{"", "mk_pub_test_nope"}
	if _, err := Load(ctx, cfg); codeOf(err) != CodeInvalidConfig {
		t.Fatalf("a malformed key next to an empty one: %v", err)
	}
	license, err := Load(ctx, server.config(storage))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(license.Close)
	if license.State() != StateValid {
		t.Fatal("the stored document was not kept")
	}
}

func TestDevPublicKeyIsIgnoredWithAWarningInTheDefaultBuild(t *testing.T) {
	if devRootHonored {
		t.Skip("the marquekeydev build honors the development root")
	}
	server := newTestServer(t)
	var warnings []string
	previous := developerWarning
	developerWarning = func(code string) { warnings = append(warnings, code) }
	t.Cleanup(func() { developerWarning = previous })
	cfg := server.config(MemoryStorage())
	devKey, _ := format.EncodePublicKey(format.ModeDev, newKey(t).Public().(ed25519.PublicKey))
	cfg.DevPublicKey = devKey
	if _, err := Load(context.Background(), cfg); err != nil || strings.Join(warnings, ",") != warningDevRootIgnored {
		t.Fatalf("load %v warnings %v", err, warnings)
	}
}

func TestAFirstOfflineActivationTakesTheKeyAndCanTravelAsAQR(t *testing.T) {
	server := newTestServer(t)
	storage := MemoryStorage()
	license, err := Load(context.Background(), server.config(storage))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(license.Close)
	if _, err := license.OfflineRequest("activation"); codeOf(err) != CodeInvalidLicenseKey {
		t.Fatalf("no key and none saved %v", err)
	}
	options := format.ActivationRequestOptions{Product: testProduct, Mode: format.ModeTest, Channel: format.ChannelFile, Now: server.clock.now().Unix()}
	text, err := license.OfflineRequest("activation", OfflineOptions{Key: testLicenseKey})
	if err != nil {
		t.Fatal(err)
	}
	lkh, _ := format.LicenseKeyHash(testLicenseKey)
	verified, err := format.VerifyActivationRequest(text, options)
	if err != nil || verified.Claims.Lkh != lkh || verified.Claims.Takeover {
		t.Fatalf("text request %+v %v", verified.Claims, err)
	}
	qr, err := license.OfflineRequest("activation", OfflineOptions{Key: testLicenseKey, QR: true})
	if err != nil || !strings.HasPrefix(qr, "MKQ1:") {
		t.Fatalf("qr %q %v", qr, err)
	}
	token, err := format.DecodeRequestQR(qr)
	if err != nil {
		t.Fatal(err)
	}
	fromQR, err := format.VerifyActivationRequest(token, options)
	if err != nil || fromQR.Claims.Lkh != lkh || fromQR.Claims.Hostname != "" || fromQR.Claims.Version != "" {
		t.Fatalf("qr request %+v %v", fromQR.Claims, err)
	}
	if err := license.InstallBundle(server.sign(fromQR.JKT, fromQR.Fingerprint)); err != nil || license.State() != StateValid {
		t.Fatalf("install %v", err)
	}
	if savedOf(t, storage)["lkh"] != lkh {
		t.Fatalf("the key of the answered request was not kept: %v", savedOf(t, storage))
	}
	if _, err := license.OfflineRequest("deactivation", OfflineOptions{QR: true}); codeOf(err) != CodeInvalidConfig {
		t.Fatalf("a deactivation as a QR %v", err)
	}
}

func TestAnOfflineTakeoverMovesPastTheEpochOfTheCopyThatSupersededThisOne(t *testing.T) {
	ctx := context.Background()
	server := newTestServer(t)
	storage := MemoryStorage()
	server.activated(t, server.config(storage))
	record, _ := storage.Read(ctx)
	saved, _ := decodeState(record.Data, testProduct)
	saved.Epoch, saved.ServerStatus, saved.ServerReason, saved.ServerEpoch = 1, serverStatusRevoked, serverReasonSuperseded, 3
	data, _ := encodeState(saved)
	if err := storage.Write(ctx, &Stored{Version: record.Version + 1, Data: data}); err != nil {
		t.Fatal(err)
	}
	license, err := Load(ctx, server.config(storage))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(license.Close)
	options := format.ActivationRequestOptions{Product: testProduct, Mode: format.ModeTest, Channel: format.ChannelFile, Now: server.clock.now().Unix()}
	plain, err := license.OfflineRequest("activation")
	if err != nil {
		t.Fatal(err)
	}
	if verified, err := format.VerifyActivationRequest(plain, options); err != nil || verified.Claims.Epoch != 1 || verified.Claims.Takeover {
		t.Fatalf("without takeover %+v %v", verified.Claims, err)
	}
	text, err := license.OfflineRequest("activation", OfflineOptions{Takeover: true})
	if err != nil {
		t.Fatal(err)
	}
	verified, err := format.VerifyActivationRequest(text, options)
	if err != nil || verified.Claims.Epoch != 4 || !verified.Claims.Takeover {
		t.Fatalf("takeover %+v %v", verified.Claims, err)
	}
	if after := savedOf(t, storage); after["epoch"] != float64(4) || after["serverEpoch"] != nil {
		t.Fatalf("saved %v", after)
	}
}

func TestOfflineRefreshAnsweredByFileIsInstalled(t *testing.T) {
	server := newTestServer(t)
	storage := MemoryStorage()
	license := server.activated(t, server.config(storage))
	request, err := license.OfflineRequest("refresh")
	if err != nil {
		t.Fatal(err)
	}
	verified, err := format.VerifyRefreshRequest(request, format.RefreshRequestOptions{Product: testProduct, Channel: format.ChannelFile, Now: server.clock.now().Unix()})
	if err != nil {
		t.Fatal(err)
	}
	server.clock.advance(60)
	if err := license.InstallBundle(server.sign(verified.JKT, verified.Fingerprint)); err != nil || license.State() != StateValid {
		t.Fatalf("install %v", err)
	}
	if err := license.InstallBundle(server.sign(verified.JKT, strings.Repeat("A", 43))); codeOf(err) != CodeInstanceMismatch {
		t.Fatalf("a bundle for a request this instance did not make: %v", err)
	}
	if _, err := license.OfflineRequest("borrow"); codeOf(err) != CodeInvalidConfig {
		t.Fatalf("unknown kind %v", err)
	}
}

func TestOfflineDeactivationDropsTheDocumentAndTargetsTheCurrentLicenseFirst(t *testing.T) {
	ctx := context.Background()
	server := newTestServer(t)
	storage := MemoryStorage()
	server.activated(t, server.config(storage))
	const old = "lic_01JB7R1N8D"
	record, _ := storage.Read(ctx)
	saved, _ := decodeState(record.Data, testProduct)
	saved.PendingDeactivation = []signedTarget{{Sub: old, Src: server.url, Epoch: 0}}
	data, _ := encodeState(saved)
	if err := storage.Write(ctx, &Stored{Version: record.Version + 1, Data: data}); err != nil {
		t.Fatal(err)
	}
	license, err := Load(ctx, server.config(storage))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(license.Close)
	before := savedOf(t, storage)
	options := format.DeactivationRequestOptions{Product: testProduct, Channel: format.ChannelFile, Now: server.clock.now().Unix()}
	subOf := func() string {
		t.Helper()
		request, err := license.OfflineRequest("deactivation")
		if err != nil {
			t.Fatal(err)
		}
		verified, err := format.VerifyDeactivationRequest(request, options)
		if err != nil {
			t.Fatal(err)
		}
		return verified.Claims.Sub
	}
	if sub := subOf(); sub != testSub || license.State() != StateUnlicensed {
		t.Fatalf("sub %s state %s", sub, license.State())
	}
	after := savedOf(t, storage)
	pending, _ := json.Marshal(after["pendingDeactivation"])
	if after["bundle"] != nil || after["lkh"] != nil || string(pending) != `[{"epoch":0,"src":"`+server.url+`","sub":"`+old+`"}]` {
		t.Fatalf("saved %v", after)
	}
	identity, _ := json.Marshal([]any{before["identity"], before["epoch"]})
	kept, _ := json.Marshal([]any{after["identity"], after["epoch"]})
	if string(identity) != string(kept) {
		t.Fatalf("identity %s %s", identity, kept)
	}
	if restarted, err := Load(ctx, server.config(storage)); err != nil || restarted.State() != StateUnlicensed {
		t.Fatalf("restarted %v", err)
	}
	if sub := subOf(); sub != old || savedOf(t, storage)["pendingDeactivation"] != nil {
		t.Fatalf("sub %s saved %v", sub, savedOf(t, storage))
	}
	if _, err := license.OfflineRequest("deactivation"); codeOf(err) != CodeInvalidConfig {
		t.Fatalf("nothing left to deactivate %v", err)
	}
}

func TestARenewAfterBeforeTheEpochIsAServerErrorAndTheNextLoadStaysValid(t *testing.T) {
	server := newTestServer(t)
	storage := MemoryStorage()
	cfg := server.config(storage)
	license := server.activated(t, cfg)
	server.mu.Lock()
	server.renewAfter = -(server.clock.now().Unix() + testDay)
	server.mu.Unlock()
	if err := license.Refresh(context.Background(), "manual"); codeOf(err) != CodeServerError {
		t.Fatalf("refresh %v", err)
	}
	if license.State() != StateValid {
		t.Fatalf("state %s", license.State())
	}
	if restarted, err := Load(context.Background(), cfg); err != nil || restarted.State() != StateValid {
		t.Fatalf("load after refresh %v %v", restarted, err)
	}
	server.mu.Lock()
	clear(server.activations)
	server.mu.Unlock()
	if err := license.Refresh(context.Background(), "manual"); codeOf(err) != CodeServerError {
		t.Fatalf("reactivation %v", err)
	}
	if server.count(routeActivate) != 2 {
		t.Fatalf("activations %d", server.count(routeActivate))
	}
	restarted, err := Load(context.Background(), cfg)
	if err != nil || restarted.State() != StateValid {
		t.Fatalf("load after reactivation %v %v", restarted, err)
	}
	if renewAfter, _ := savedOf(t, storage)["renewAfter"].(float64); renewAfter < 0 {
		t.Fatalf("stored renewAfter %v", renewAfter)
	}
}

func TestAServerTimeBeforeTheEpochIsAServerError(t *testing.T) {
	server := newTestServer(t)
	storage := MemoryStorage()
	cfg := server.config(storage)
	license := server.activated(t, cfg)
	stub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/"+routeRefresh) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"serverStatus":"active","changed":false,"renewAfter":"2099-01-01T00:00:00Z","serverTime":"1969-12-31T23:59:59Z"}`))
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	t.Cleanup(stub.Close)
	server.http.Config.Handler = stub.Config.Handler
	if err := license.Refresh(context.Background(), "manual"); codeOf(err) != CodeServerError {
		t.Fatalf("refresh %v", err)
	}
	if restarted, err := Load(context.Background(), cfg); err != nil || restarted.State() != StateValid {
		t.Fatalf("load %v %v", restarted, err)
	}
}

func TestUsageOutsideTheGrammarOrPastThirtyTwoKeysIsDropped(t *testing.T) {
	server := newTestServer(t)
	license := server.activated(t, server.config(MemoryStorage()))
	license.ReportUsage(map[LimitKey]int64{"seats": 2})
	counters := map[LimitKey]int64{"Seats": 3, "": 1, strings.Repeat("a", 129): 1, "servers": -1}
	for index := range 100 {
		counters["k"+strconv.Itoa(index)] = int64(index)
	}
	license.ReportUsage(counters)
	if _, err := license.OfflineRequest("refresh"); err != nil {
		t.Fatalf("offline refresh %v", err)
	}
	if _, err := license.OfflineRequest("activation"); err != nil {
		t.Fatalf("offline activation %v", err)
	}
	server.setDown(true)
	_ = license.Refresh(context.Background(), "manual")
	server.setDown(false)
	license.ReportUsage(map[LimitKey]int64{"fresh": 1, "seats": 9})
	server.clock.advance(60)
	if err := license.Refresh(context.Background(), "manual"); err != nil {
		t.Fatal(err)
	}
	server.mu.Lock()
	bodies := server.bodies[routeRefresh]
	last := bodies[len(bodies)-1]
	server.mu.Unlock()
	var sent struct {
		Usage map[string]int64 `json:"usage"`
	}
	if err := json.Unmarshal([]byte(last), &sent); err != nil {
		t.Fatal(err)
	}
	if len(sent.Usage) != format.UsageKeysMax {
		t.Fatalf("usage keys %d", len(sent.Usage))
	}
	if _, isKept := sent.Usage["Seats"]; isKept {
		t.Fatal("a key outside the grammar was kept")
	}
	if seats := sent.Usage["seats"]; seats != 9 {
		t.Fatalf("seats %d", seats)
	}
}

func TestAFailedRenameRemovesTheTemporaryFile(t *testing.T) {
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, storageFileName), 0o700); err != nil {
		t.Fatal(err)
	}
	storage := FileStorage(dir)
	if err := storage.Write(context.Background(), &Stored{Version: 1, Data: "{}"}); err == nil {
		t.Fatal("expected the rename to fail")
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 1 || entries[0].Name() != storageFileName {
		t.Fatalf("entries %v %v", entries, err)
	}
}
