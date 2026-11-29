package marquekey_test

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"marquekey.com/go"
)

type step map[string]any

type worldInfo struct {
	URL       string `json:"url"`
	RelayURL  string `json:"relayUrl"`
	PublicKey string `json:"publicKey"`
	Product   string `json:"product"`
	Key       string `json:"key"`
	OtherKey  string `json:"otherKey"`
	Start     int64  `json:"start"`
}

type world struct {
	t        *testing.T
	in       io.WriteCloser
	out      *bufio.Scanner
	info     worldInfo
	clock    atomic.Int64
	answered string
}

type goClient struct {
	license *marquekey.License
	storage marquekey.Storage
	dir     string
}

var worldOps = []string{"advance", "server", "canned", "uncanned", "drop", "undrop", "forget", "acceptEpoch", "revoke", "answerOffline", "warnings", "branding", "links", "offerTrial", "approveTrial", "issueCode", "publishRelease", "tamperRelease", "relayReason", "relayExport", "relayImport", "floating"}

func startWorld(t *testing.T) *world {
	t.Helper()
	bun, err := exec.LookPath("bun")
	if err != nil {
		if os.Getenv("CI") != "" {
			t.Fatal("bun is not installed; the differential test runs the TypeScript SDK")
		}
		t.Skip("bun is not installed; the differential test runs the TypeScript SDK")
	}
	cmd := exec.Command(bun, "testdata/differential/world.ts")
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	in, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	w := &world{t: t, in: in, out: bufio.NewScanner(out)}
	w.out.Buffer(make([]byte, 0, 1<<20), 4<<20)
	t.Cleanup(func() {
		_ = in.Close()
		if err := cmd.Wait(); err != nil {
			t.Errorf("world: %v\n%s", err, stderr.String())
		}
	})
	if !w.out.Scan() || json.Unmarshal(w.out.Bytes(), &w.info) != nil {
		t.Fatalf("world did not start: %s", stderr.String())
	}
	w.clock.Store(w.info.Start)
	return w
}

func (w *world) now() time.Time {
	return time.Unix(w.clock.Load(), 0)
}

func (w *world) send(command step) map[string]any {
	w.t.Helper()
	line, _ := json.Marshal(command)
	if _, err := w.in.Write(append(line, '\n')); err != nil {
		w.t.Fatal(err)
	}
	if !w.out.Scan() {
		w.t.Fatalf("world stopped after %s", line)
	}
	var answer map[string]any
	if err := json.Unmarshal(w.out.Bytes(), &answer); err != nil {
		w.t.Fatal(err)
	}
	return answer
}

func (w *world) resolve(command step) step {
	resolved := step{}
	for name, value := range command {
		if text, ok := value.(string); ok {
			value = strings.NewReplacer("$key", w.info.Key, "$otherKey", w.info.OtherKey).Replace(text)
		}
		resolved[name] = value
	}
	return resolved
}

func normalized(value any) map[string]any {
	data, _ := json.Marshal(value)
	var result map[string]any
	_ = json.Unmarshal(data, &result)
	return result
}

func goSnapshot(license *marquekey.License, answered string, err error) map[string]any {
	snapshot := map[string]any{"state": "", "reason": "", "serverStatus": "", "serverReason": "", "sso": false, "audit": false, "seats": 0, "upgrade": []any{}, "answered": answered, "error": nil}
	if license != nil {
		seats, isLimited := license.Limit("seats")
		snapshot["state"], snapshot["reason"] = string(license.State()), license.Reason()
		snapshot["serverStatus"], snapshot["serverReason"] = license.ServerStatus(), license.ServerReason()
		snapshot["sso"], snapshot["audit"], snapshot["seats"] = license.Has("sso"), license.Has("audit"), seats
		if !isLimited {
			snapshot["seats"] = "unlimited"
		}
		upgrade := []any{}
		for _, feature := range []string{"reports", "constructor", ""} {
			if link := license.UpgradeURL(feature); link != "" {
				upgrade = append(upgrade, link)
			} else {
				upgrade = append(upgrade, nil)
			}
		}
		snapshot["upgrade"] = upgrade
	}
	var failure *marquekey.Error
	switch {
	case errors.As(err, &failure):
		cause := ""
		if failure.Code == marquekey.CodeInvalidDocument || failure.Code == marquekey.CodeInstanceMismatch {
			cause = failure.Cause
		}
		var status any
		if failure.Status != 0 {
			status = failure.Status
		}
		snapshot["error"] = map[string]any{"code": string(failure.Code), "status": status, "cause": cause}
	case err != nil:
		snapshot["error"] = map[string]any{"code": err.Error(), "status": nil, "cause": ""}
	}
	return normalized(snapshot)
}

type brandVector struct {
	Input struct {
		Bundle  string            `json:"bundle"`
		Product string            `json:"product"`
		Roots   []string          `json:"roots"`
		Now     int64             `json:"now"`
		Assets  map[string]string `json:"assets"`
	} `json:"input"`
}

func (w *world) goBrand(ctx context.Context, file string) error {
	data, err := os.ReadFile(filepath.Join("..", "format", "vectors", "brand", file))
	if err != nil {
		w.t.Fatal(err)
	}
	var vector brandVector
	if err := json.Unmarshal(data, &vector); err != nil {
		w.t.Fatal(err)
	}
	assets := map[string][]byte{}
	for path, text := range vector.Input.Assets {
		assets[path], _ = base64.RawURLEncoding.DecodeString(text)
	}
	at := time.Unix(vector.Input.Now, 0)
	cfg := marquekey.Config{Product: vector.Input.Product, PublicKeys: vector.Input.Roots, Storage: marquekey.MemoryStorage(), Clock: func() time.Time { return at }}
	brand, err := marquekey.VerifyBrand(ctx, cfg, vector.Input.Bundle, assets)
	if err == nil {
		w.answered = fmt.Sprintf("%s/%d/%d", brand.Sub, brand.Ver, len(brand.Assets))
	}
	return err
}

func recentReqsOf(ctx context.Context, storage marquekey.Storage) string {
	record, _ := storage.Read(ctx)
	var saved struct {
		Memory struct {
			RecentReqs []string `json:"recentReqs"`
		} `json:"memory"`
	}
	if record != nil {
		_ = json.Unmarshal([]byte(record.Data), &saved)
	}
	return fmt.Sprint(len(saved.Memory.RecentReqs))
}

func (w *world) goStep(ctx context.Context, clients map[string]*goClient, command step) (*marquekey.License, error) {
	name, _ := command["client"].(string)
	text := func(field string) string {
		value, _ := command[field].(string)
		return value
	}
	if command["op"] == "verifyBrand" {
		return nil, w.goBrand(ctx, text("vector"))
	}
	if command["op"] == "load" {
		storage := marquekey.MemoryStorage()
		if from, ok := command["from"].(string); ok {
			record, _ := clients[from].storage.Read(ctx)
			_ = storage.Write(ctx, record)
		}
		publicKey := w.info.PublicKey
		if key, ok := command["publicKey"].(string); ok {
			publicKey = key
		}
		server := w.info.URL
		if command["relay"] == true {
			server = w.info.RelayURL
		}
		license, err := marquekey.Load(ctx, marquekey.Config{
			Product: w.info.Product, PublicKeys: []string{publicKey}, Server: server, Storage: storage, Clock: w.now,
		})
		if err == nil {
			w.t.Cleanup(license.Close)
			clients[name] = &goClient{license: license, storage: storage, dir: w.t.TempDir()}
		}
		return license, err
	}
	current := clients[name]
	license := current.license
	replaced := func(next *marquekey.License, err error) (*marquekey.License, error) {
		if err != nil {
			return license, err
		}
		license.Close()
		current.license = next
		w.t.Cleanup(next.Close)
		return next, nil
	}
	config := marquekey.Config{Product: w.info.Product, PublicKeys: []string{w.info.PublicKey}, Server: w.info.URL, Storage: current.storage, Clock: w.now}
	switch command["op"] {
	case "trialUrl":
		link, err := marquekey.TrialURL(config, marquekey.TrialOptions{ReturnURL: text("returnUrl")})
		w.answered, _, _ = strings.Cut(link, "#")
		if err == nil && command["approve"] == true {
			w.send(step{"op": "approveTrial", "url": link})
		}
		return license, err
	case "claimTrial":
		return replaced(marquekey.ClaimTrial(ctx, config))
	case "redeem":
		w.send(step{"op": "issueCode", "code": text("reissue")})
		return replaced(marquekey.RedeemActivationCode(ctx, config, text("code")))
	case "checkUpdate":
		update, err := license.CheckUpdate(ctx, text("slug"), text("channel"))
		w.answered = "none"
		if update != nil {
			w.answered = update.Name + "/" + update.Channel + "/" + update.Version
		}
		return license, err
	case "download":
		err := license.Download(ctx, text("file"), current.dir)
		names := []string{}
		entries, _ := os.ReadDir(current.dir)
		for _, entry := range entries {
			names = append(names, entry.Name())
		}
		w.answered = strings.Join(names, ",")
		return license, err
	case "activate":
		return license, license.Activate(ctx, text("key"))
	case "refresh":
		return license, license.Refresh(ctx, "manual")
	case "deactivate":
		return license, license.Deactivate(ctx)
	case "borrow":
		return license, license.Borrow(ctx, int64(command["seconds"].(int)))
	case "release":
		return license, license.Release(ctx)
	case "recentReqs":
		w.answered = recentReqsOf(ctx, current.storage)
		return license, nil
	case "markRestored":
		return license, license.MarkRestored(ctx)
	case "confirmTakeover":
		return license, license.ConfirmTakeover(ctx)
	case "setServer":
		return license, license.SetServer(ctx, text("url"))
	case "installBundle":
		return license, license.InstallBundle(text("text"))
	case "offlineRequest":
		_, err := license.OfflineRequest(text("kind"), offlineOptionsOf(command))
		return license, err
	case "offlineRoundTrip":
		request, err := license.OfflineRequest(text("kind"), offlineOptionsOf(command))
		if err != nil {
			return license, err
		}
		answer := w.send(step{"op": "answerOffline", "text": request})["text"].(string)
		if text("kind") == "deactivation" {
			w.answered = answer
			return license, nil
		}
		return license, license.InstallBundle(answer)
	case "reportUsage":
		counters := map[string]int64{}
		for key, value := range command["counters"].(map[string]any) {
			counters[key] = int64(value.(int))
		}
		license.ReportUsage(counters)
		return license, nil
	}
	return license, nil
}

func offlineOptionsOf(command step) marquekey.OfflineOptions {
	key, _ := command["key"].(string)
	takeover, _ := command["takeover"].(bool)
	qr, _ := command["qr"].(bool)
	return marquekey.OfflineOptions{Key: key, Takeover: takeover, QR: qr}
}

func runScenario(t *testing.T, steps []step) {
	w := startWorld(t)
	ctx := context.Background()
	clients := map[string]*goClient{}
	for index, raw := range steps {
		command := w.resolve(raw)
		want := w.send(command)
		if slices.Contains(worldOps, command["op"].(string)) {
			if command["op"] == "advance" {
				w.clock.Add(int64(command["seconds"].(int)))
			}
			continue
		}
		w.answered = ""
		license, err := w.goStep(ctx, clients, command)
		if got := goSnapshot(license, w.answered, err); !reflect.DeepEqual(got, want) {
			t.Fatalf("step %d %v:\n  go %v\n  ts %v", index, command, got, want)
		}
	}
	if got, want := goWarnings(), w.send(step{"op": "warnings"})["warnings"]; !reflect.DeepEqual(got, want) {
		t.Fatalf("warnings: go %v, ts %v", got, want)
	}
}

func goWarnings() []any {
	capturedWarnings.Lock()
	defer capturedWarnings.Unlock()
	codes := []string{}
	for _, line := range strings.Split(strings.TrimSpace(capturedWarnings.buffer.String()), "\n") {
		if code, ok := strings.CutPrefix(line, "marquekey: "); ok && !slices.Contains(codes, code) {
			codes = append(codes, code)
		}
	}
	slices.Sort(codes)
	result := []any{}
	for _, code := range codes {
		result = append(result, code)
	}
	return result
}

var capturedWarnings = struct {
	sync.Mutex
	buffer bytes.Buffer
}{}

type warningWriter struct{}

func (warningWriter) Write(p []byte) (int, error) {
	capturedWarnings.Lock()
	defer capturedWarnings.Unlock()
	return capturedWarnings.buffer.Write(p)
}

func TestMain(m *testing.M) {
	log.SetOutput(warningWriter{})
	log.SetFlags(0)
	os.Exit(m.Run())
}

const (
	day           = 86400
	documentLife  = 30 * day
	documentGrace = 14 * day
)

const (
	salesOnlyBranding = `{"schema":"branding.v1","locale":"en","name":"Acme","colors":{"light":{"primary":"#1d4ed8","accent":"#e0e7ff","background":"#ffffff","foreground":"#111827"},"dark":{"primary":"#1d4ed8","accent":"#e0e7ff","background":"#ffffff","foreground":"#111827"}},"logos":{"light":null,"dark":null,"favicon":null},"links":{"storeUrl":null,"portalUrl":null,"supportUrl":null,"salesContactUrl":"https://store.acme.test/prod/contact"},"texts":{"sdk.expired":"","sdk.grace":"","sdk.featureNotLicensed":"","sdk.instanceLimitReached":"","sdk.unlicensed":""}}`
	reportsLinks      = `{"schema":"publicLinks.v1","storeUrl":null,"portalUrl":null,"buyUrl":"https://store.acme.test/prod/buy","trialUrl":null,"salesContactUrl":null,"supportUrl":null,"trialDays":null,"upgradeUrls":{"reports":"https://store.acme.test/prod/buy?feature=reports"}}`
)

var scenarios = map[string][]step{
	"the upgrade links with no links saved, with links saved and for inherited names": {
		{"op": "branding", "body": salesOnlyBranding},
		{"op": "load", "client": "a"},
		{"op": "activate", "client": "a", "key": "$key"},
		{"op": "links", "body": reportsLinks},
		{"op": "advance", "seconds": day},
		{"op": "refresh", "client": "a"},
		{"op": "load", "client": "b", "from": "a"},
	},
	"activation, grace and expiry with the server down": {
		{"op": "load", "client": "a"},
		{"op": "refresh", "client": "a"},
		{"op": "activate", "client": "a", "key": "mk_lic_test_unknown-key"},
		{"op": "activate", "client": "a", "key": "$key"},
		{"op": "activate", "client": "a", "key": "$key"},
		{"op": "refresh", "client": "a"},
		{"op": "drop", "route": "refresh"},
		{"op": "drop", "route": "revocations"},
		{"op": "advance", "seconds": documentLife},
		{"op": "refresh", "client": "a"},
		{"op": "advance", "seconds": documentGrace},
		{"op": "read", "client": "a"},
		{"op": "load", "client": "b", "from": "a"},
	},
	"server statuses keep the document until revoked": {
		{"op": "load", "client": "a"},
		{"op": "activate", "client": "a", "key": "$key"},
		{"op": "server", "serverStatus": "suspended", "reason": "payment_failed"},
		{"op": "refresh", "client": "a"},
		{"op": "server", "serverStatus": "ended", "reason": "contract_ended"},
		{"op": "refresh", "client": "a"},
		{"op": "server", "serverStatus": "active", "changed": true},
		{"op": "advance", "seconds": 3600},
		{"op": "refresh", "client": "a"},
		{"op": "server", "serverStatus": "revoked", "reason": "revoked"},
		{"op": "advance", "seconds": 61},
		{"op": "refresh", "client": "a"},
		{"op": "deactivate", "client": "a"},
	},
	"API rejections, redirects, oversized answers and backoff": {
		{"op": "load", "client": "a"},
		{"op": "activate", "client": "a", "key": "$key"},
		{"op": "canned", "route": "refresh", "status": 409, "body": `{"code":"license_suspended","message":"m","nextStep":"n","docUrl":"https://docs.marquekey.com/errors/license_suspended"}`},
		{"op": "refresh", "client": "a"},
		{"op": "canned", "route": "refresh", "status": 302, "headers": map[string]string{"location": "https://elsewhere.example.com"}},
		{"op": "refresh", "client": "a"},
		{"op": "canned", "route": "refresh", "status": 200, "body": `{"serverStatus":"active"}`},
		{"op": "refresh", "client": "a"},
		{"op": "canned", "route": "refresh", "status": 200, "body": `"` + strings.Repeat("x", 600_000) + `"`},
		{"op": "refresh", "client": "a"},
		{"op": "canned", "route": "refresh", "status": 503, "body": `{"code":"service_unavailable","message":"m","nextStep":"n","docUrl":"https://docs.marquekey.com/errors/service_unavailable"}`},
		{"op": "refresh", "client": "a"},
		{"op": "uncanned", "route": "refresh"},
		{"op": "refresh", "client": "a"},
		{"op": "advance", "seconds": 61},
		{"op": "refresh", "client": "a"},
		{"op": "drop", "route": "activate"},
		{"op": "load", "client": "b"},
		{"op": "activate", "client": "b", "key": "$key"},
		{"op": "setServer", "client": "b", "url": "ftp://licenses.example.com"},
	},
	"restore, takeover and taking the license back": {
		{"op": "load", "client": "a"},
		{"op": "activate", "client": "a", "key": "$key"},
		{"op": "load", "client": "b", "from": "a"},
		{"op": "markRestored", "client": "b"},
		{"op": "markRestored", "client": "b"},
		{"op": "refresh", "client": "b"},
		{"op": "refresh", "client": "a"},
		{"op": "confirmTakeover", "client": "b"},
		{"op": "advance", "seconds": 60},
		{"op": "refresh", "client": "a"},
		{"op": "confirmTakeover", "client": "a"},
		{"op": "advance", "seconds": 60},
		{"op": "refresh", "client": "b"},
		{"op": "load", "client": "c"},
		{"op": "confirmTakeover", "client": "c"},
	},
	"a restored copy whose epoch the vendor accepts in the panel goes on without confirming": {
		{"op": "load", "client": "a"},
		{"op": "activate", "client": "a", "key": "$key"},
		{"op": "load", "client": "b", "from": "a"},
		{"op": "markRestored", "client": "b"},
		{"op": "refresh", "client": "b"},
		{"op": "acceptEpoch", "epoch": 1},
		{"op": "advance", "seconds": 60},
		{"op": "refresh", "client": "b"},
		{"op": "refresh", "client": "a"},
		{"op": "load", "client": "c", "from": "b"},
		{"op": "server", "serverStatus": "active", "reason": "vendor_closed"},
		{"op": "markRestored", "client": "c"},
		{"op": "acceptEpoch", "epoch": 2},
		{"op": "refresh", "client": "c"},
		{"op": "server", "serverStatus": "suspended", "reason": "manual"},
		{"op": "refresh", "client": "c"},
	},
	"a restored server reactivates once per renewal": {
		{"op": "load", "client": "a"},
		{"op": "activate", "client": "a", "key": "$key"},
		{"op": "forget"},
		{"op": "refresh", "client": "a"},
		{"op": "forget"},
		{"op": "advance", "seconds": 61},
		{"op": "refresh", "client": "a"},
	},
	"clock rollback and recovery": {
		{"op": "load", "client": "a"},
		{"op": "activate", "client": "a", "key": "$key"},
		{"op": "advance", "seconds": -2 * day},
		{"op": "read", "client": "a"},
		{"op": "advance", "seconds": 2 * day},
		{"op": "read", "client": "a"},
	},
	"offline requests and installBundle": {
		{"op": "load", "client": "a"},
		{"op": "offlineRequest", "client": "a", "kind": "activation"},
		{"op": "offlineRequest", "client": "a", "kind": "refresh"},
		{"op": "activate", "client": "a", "key": "$key"},
		{"op": "reportUsage", "client": "a", "counters": map[string]any{"seats": 3}},
		{"op": "advance", "seconds": 3600},
		{"op": "offlineRoundTrip", "client": "a", "kind": "refresh"},
		{"op": "offlineRoundTrip", "client": "a", "kind": "activation"},
		{"op": "offlineRequest", "client": "a", "kind": "deactivation"},
		{"op": "installBundle", "client": "a", "text": "mkb1~not-a-bundle"},
		{"op": "load", "client": "b"},
		{"op": "installBundle", "client": "b", "text": "mkb1~not-a-bundle"},
	},
	"a first activation without network from the key, by text and by QR, and an offline takeover": {
		{"op": "load", "client": "a"},
		{"op": "offlineRoundTrip", "client": "a", "kind": "activation", "key": "$key", "qr": true},
		{"op": "advance", "seconds": 3600},
		{"op": "offlineRoundTrip", "client": "a", "kind": "refresh", "qr": true},
		{"op": "offlineRequest", "client": "a", "kind": "deactivation", "qr": true},
		{"op": "load", "client": "b"},
		{"op": "offlineRoundTrip", "client": "b", "kind": "activation", "key": "$otherKey"},
		{"op": "refresh", "client": "b"},
		{"op": "load", "client": "c", "from": "a"},
		{"op": "markRestored", "client": "c"},
		{"op": "refresh", "client": "c"},
		{"op": "refresh", "client": "a"},
		{"op": "offlineRoundTrip", "client": "c", "kind": "refresh", "takeover": true},
		{"op": "advance", "seconds": 60},
		{"op": "refresh", "client": "a"},
		{"op": "offlineRoundTrip", "client": "a", "kind": "activation", "takeover": true, "qr": true},
		{"op": "refresh", "client": "c"},
	},
	"an offline deactivation drops the document and targets the current license before the pending one": {
		{"op": "load", "client": "a"},
		{"op": "activate", "client": "a", "key": "$key"},
		{"op": "drop", "route": "deactivate"},
		{"op": "activate", "client": "a", "key": "$otherKey"},
		{"op": "undrop", "route": "deactivate"},
		{"op": "offlineRoundTrip", "client": "a", "kind": "deactivation"},
		{"op": "load", "client": "b", "from": "a"},
		{"op": "offlineRoundTrip", "client": "a", "kind": "deactivation"},
		{"op": "offlineRequest", "client": "a", "kind": "deactivation"},
	},
	"an empty public key loads unlicensed and refuses what needs a root": {
		{"op": "load", "client": "a"},
		{"op": "activate", "client": "a", "key": "$key"},
		{"op": "load", "client": "b", "from": "a", "publicKey": ""},
		{"op": "refresh", "client": "b"},
		{"op": "activate", "client": "b", "key": "$key"},
		{"op": "confirmTakeover", "client": "b"},
		{"op": "offlineRequest", "client": "b", "kind": "refresh"},
		{"op": "installBundle", "client": "b", "text": "mkb1~not-a-bundle"},
		{"op": "deactivate", "client": "b"},
		{"op": "load", "client": "c", "from": "b"},
	},
	"a revoked issuer expires the document": {
		{"op": "load", "client": "a"},
		{"op": "activate", "client": "a", "key": "$key"},
		{"op": "revoke", "seq": 1},
		{"op": "refresh", "client": "a"},
		{"op": "load", "client": "b", "from": "a"},
	},
	"a trial is requested, approved and claimed": {
		{"op": "load", "client": "a"},
		{"op": "claimTrial", "client": "a"},
		{"op": "trialUrl", "client": "a", "returnUrl": "https://panel.acme.test/license"},
		{"op": "offerTrial"},
		{"op": "trialUrl", "client": "a", "returnUrl": "http://panel.acme.test/license"},
		{"op": "trialUrl", "client": "a", "returnUrl": "https://panel.acme.test/license"},
		{"op": "claimTrial", "client": "a"},
		{"op": "trialUrl", "client": "a", "returnUrl": "https://panel.acme.test/license", "approve": true},
		{"op": "claimTrial", "client": "a"},
		{"op": "refresh", "client": "a"},
		{"op": "claimTrial", "client": "a"},
		{"op": "load", "client": "b", "from": "a"},
	},
	"an activation code activates once and an unknown one is refused": {
		{"op": "load", "client": "a"},
		{"op": "redeem", "client": "a", "code": "ZZZZ-ZZZZ"},
		{"op": "redeem", "client": "a", "code": " - "},
		{"op": "issueCode", "code": "AB7K9QZX"},
		{"op": "redeem", "client": "a", "code": " ab7k-9qzx ", "reissue": "AB7K9QZX"},
		{"op": "refresh", "client": "a"},
		{"op": "load", "client": "b"},
		{"op": "redeem", "client": "b", "code": "AB7K-9QZX"},
		{"op": "activate", "client": "a", "key": "$key"},
	},
	"updates are verified, downloaded and rolled forward": {
		{"op": "load", "client": "a"},
		{"op": "checkUpdate", "client": "a", "slug": "cli"},
		{"op": "activate", "client": "a", "key": "$key"},
		{"op": "checkUpdate", "client": "a", "slug": "cli"},
		{"op": "download", "client": "a", "file": "app.tar.gz"},
		{"op": "publishRelease", "slug": "cli", "version": "1.0.0", "age": 100, "files": map[string]string{"app.tar.gz": "one", "bin/tool": "tool"}},
		{"op": "checkUpdate", "client": "a", "slug": "cli"},
		{"op": "download", "client": "a", "file": "../escape"},
		{"op": "download", "client": "a", "file": "bin/tool"},
		{"op": "download", "client": "a", "file": "app.tar.gz"},
		{"op": "checkUpdate", "client": "a", "slug": "cli"},
		{"op": "checkUpdate", "client": "a", "slug": "cli", "channel": "beta"},
		{"op": "load", "client": "b", "from": "a"},
		{"op": "checkUpdate", "client": "b", "slug": "cli"},
		{"op": "publishRelease", "slug": "server", "version": "9.0.0", "age": 5000, "files": map[string]string{"server": "s"}},
		{"op": "checkUpdate", "client": "a", "slug": "server"},
		{"op": "download", "client": "a", "file": "server"},
		{"op": "publishRelease", "slug": "cli", "version": "0.9.0", "age": 200, "files": map[string]string{"app.tar.gz": "old"}},
		{"op": "checkUpdate", "client": "a", "slug": "cli"},
		{"op": "publishRelease", "slug": "cli", "version": "2.0.0", "age": 50, "files": map[string]string{"app.tar.gz": "two"}},
		{"op": "tamperRelease"},
		{"op": "checkUpdate", "client": "a", "slug": "cli"},
		{"op": "download", "client": "a", "file": "app.tar.gz"},
		{"op": "publishRelease", "slug": "cli", "version": "3.0.0", "age": 10, "life": 60, "files": map[string]string{"app.tar.gz": "three"}},
		{"op": "advance", "seconds": 120},
		{"op": "checkUpdate", "client": "a", "slug": "cli"},
	},
	"floating leases: checkout on activation, pool_exhausted, borrow, release and checkout after lease_not_found": {
		{"op": "floating", "pool": 2},
		{"op": "load", "client": "a"},
		{"op": "activate", "client": "a", "key": "$key"},
		{"op": "load", "client": "b"},
		{"op": "activate", "client": "b", "key": "$key"},
		{"op": "refresh", "client": "b"},
		{"op": "release", "client": "a"},
		{"op": "activate", "client": "b", "key": "$key"},
		{"op": "borrow", "client": "a", "seconds": 7200},
		{"op": "release", "client": "b"},
		{"op": "borrow", "client": "a", "seconds": 7200},
		{"op": "advance", "seconds": 3600},
		{"op": "refresh", "client": "a"},
		{"op": "server", "serverStatus": "active", "reason": "lease_not_found"},
		{"op": "refresh", "client": "a"},
		{"op": "server", "serverStatus": "active"},
		{"op": "advance", "seconds": 7201},
		{"op": "read", "client": "a"},
		{"op": "release", "client": "a"},
		{"op": "refresh", "client": "a"},
		{"op": "load", "client": "c", "from": "a"},
	},
	"a relay keeps the exported request and its answer installs after hourly check-ins": {
		{"op": "load", "client": "a", "relay": true},
		{"op": "activate", "client": "a", "key": "$key"},
		{"op": "activate", "client": "a", "key": "$key"},
		{"op": "refresh", "client": "a"},
		{"op": "relayExport"},
		{"op": "advance", "seconds": 3600},
		{"op": "refresh", "client": "a"},
		{"op": "advance", "seconds": 3600},
		{"op": "refresh", "client": "a"},
		{"op": "recentReqs", "client": "a"},
		{"op": "relayImport"},
		{"op": "advance", "seconds": 3600},
		{"op": "refresh", "client": "a"},
		{"op": "recentReqs", "client": "a"},
		{"op": "relayReason", "reason": "request_expired"},
		{"op": "refresh", "client": "a"},
		{"op": "relayReason", "reason": "epoch_conflict"},
		{"op": "refresh", "client": "a"},
		{"op": "relayReason"},
		{"op": "markRestored", "client": "a"},
		{"op": "refresh", "client": "a"},
		{"op": "deactivate", "client": "a"},
		{"op": "load", "client": "b", "from": "a"},
	},
	"verifyBrand with a vector of assets": {
		{"op": "verifyBrand", "vector": "valid.json"},
		{"op": "verifyBrand", "vector": "valid-no-assets.json"},
		{"op": "verifyBrand", "vector": "asset-altered.json"},
		{"op": "verifyBrand", "vector": "asset-missing.json"},
		{"op": "verifyBrand", "vector": "asset-unsigned.json"},
		{"op": "verifyBrand", "vector": "asset-duplicate-path.json"},
		{"op": "verifyBrand", "vector": "revoked-in-bundle.json"},
		{"op": "verifyBrand", "vector": "expired.json"},
		{"op": "verifyBrand", "vector": "wrong-audience.json"},
	},
	"replacing the key deactivates the old license after the new one is installed": {
		{"op": "load", "client": "a"},
		{"op": "activate", "client": "a", "key": "$key"},
		{"op": "drop", "route": "deactivate"},
		{"op": "activate", "client": "a", "key": "$otherKey"},
		{"op": "undrop", "route": "deactivate"},
		{"op": "refresh", "client": "a"},
		{"op": "activate", "client": "a", "key": "$key"},
	},
}

func TestTheGoSDKBehavesLikeTheTypeScriptSDK(t *testing.T) {
	for name, steps := range scenarios {
		t.Run(name, func(t *testing.T) {
			capturedWarnings.Lock()
			capturedWarnings.buffer.Reset()
			capturedWarnings.Unlock()
			runScenario(t, steps)
		})
	}
}
