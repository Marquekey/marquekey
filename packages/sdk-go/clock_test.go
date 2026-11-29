package marquekey

import (
	"context"
	"testing"
	"time"
)

func reloaded(t *testing.T, license *License) {
	t.Helper()
	if err := license.Reload(context.Background()); err != nil {
		t.Fatal(err)
	}
}

func TestAForwardClockCorrectedRecoversWithARefresh(t *testing.T) {
	server := newTestServer(t)
	storage := MemoryStorage()
	license := server.activated(t, server.config(storage))
	server.clock.advance(7 * testDay)
	reloaded(t, license)
	if license.State() != StateValid {
		t.Fatalf("ahead: %s %s", license.State(), license.Reason())
	}
	server.clock.advance(-7 * testDay)
	reloaded(t, license)
	if license.State() != StateExpired || license.Reason() != string(CodeClockRollback) {
		t.Fatalf("corrected: %s %s", license.State(), license.Reason())
	}
	if err := license.Refresh(context.Background(), "manual"); err != nil {
		t.Fatal(err)
	}
	if license.State() != StateValid {
		t.Fatalf("after refresh: %s %s", license.State(), license.Reason())
	}
	restarted, err := Load(context.Background(), server.config(storage))
	if err != nil || restarted.State() != StateValid {
		t.Fatalf("restarted: %v %v", restarted, err)
	}
	restarted.Close()
}

func TestAYearAheadKeepsTheMarkAtGraceUntilAndAnActivationRecovers(t *testing.T) {
	server := newTestServer(t)
	storage := MemoryStorage()
	license := server.activated(t, server.config(storage))
	server.clock.advance(365 * testDay)
	reloaded(t, license)
	saved, err := decodeStored(storage)
	if err != nil {
		t.Fatal(err)
	}
	graceUntil := testStart + testLife + testGrace
	if saved.Memory.MaxSeenNow != graceUntil {
		t.Fatalf("mark %d, want graceUntil %d", saved.Memory.MaxSeenNow, graceUntil)
	}
	server.clock.advance(-365*testDay + 3600)
	reloaded(t, license)
	if license.Reason() != string(CodeClockRollback) {
		t.Fatalf("corrected: %s %s", license.State(), license.Reason())
	}
	if err := license.Activate(context.Background(), testLicenseKey); err != nil {
		t.Fatal(err)
	}
	if license.State() != StateValid {
		t.Fatalf("after activation: %s %s", license.State(), license.Reason())
	}
}

func TestAReplicaThatNeverRefreshesTakesTheDocumentOfAnother(t *testing.T) {
	server := newTestServer(t)
	storage := MemoryStorage()
	refresher := server.activated(t, server.config(storage))
	cfg := server.config(storage)
	cfg.AutoRefresh = false
	passive, err := Load(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer passive.Close()
	server.clock.advance(testLife - testDay)
	if err := refresher.Refresh(context.Background(), "job"); err != nil {
		t.Fatal(err)
	}
	server.clock.advance(2 * testDay)
	deadline := time.Now().Add(2 * time.Second)
	for passive.State() != StateValid && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if passive.State() != StateValid {
		t.Fatalf("subscribed replica: %s %s", passive.State(), passive.Reason())
	}
	unsubscribed, err := Load(context.Background(), Config{Product: testProduct, PublicKeys: []string{server.publicKey}, Server: server.url, Storage: plainStorage{storage}, Clock: server.clock.now})
	if err != nil {
		t.Fatal(err)
	}
	defer unsubscribed.Close()
	server.clock.advance(testLife - 3*testDay)
	if err := refresher.Refresh(context.Background(), "job"); err != nil {
		t.Fatal(err)
	}
	server.clock.advance(3 * testDay)
	if unsubscribed.State() == StateValid {
		t.Fatal("a replica without Subscribe saw the new document before Reload")
	}
	reloaded(t, unsubscribed)
	if unsubscribed.State() != StateValid {
		t.Fatalf("reloaded replica: %s %s", unsubscribed.State(), unsubscribed.Reason())
	}
}

type plainStorage struct {
	Storage
}

func TestAHeartbeatListThatRevokesTheIssuerWaitsForTheRefresh(t *testing.T) {
	server := newTestServer(t)
	license := server.activated(t, server.config(MemoryStorage()))
	server.revokeIssuer(t)
	server.mu.Lock()
	server.changed, server.refreshDown = true, true
	server.mu.Unlock()
	err := license.do(func(c *core) error {
		_, err := c.heartbeat(context.Background())
		return err
	})
	if err == nil {
		t.Fatal("the refresh after the heartbeat should fail")
	}
	if license.State() != StateValid || !license.Has("sso") {
		t.Fatalf("after heartbeat: %s %s", license.State(), license.Reason())
	}
}

func TestMetadataNumbersAreNumbersWhenExactAndTextOtherwise(t *testing.T) {
	server := newTestServer(t)
	server.meta = `{"ratio":1.5,"offset":-2,"scale":2e3,"big":9007199254740993,"tiers":[0.5,2]}`
	license := server.activated(t, server.config(MemoryStorage()))
	var plain map[string]any
	if err := license.Metadata(&plain); err != nil {
		t.Fatal(err)
	}
	want := map[string]any{"ratio": 1.5, "offset": float64(-2), "scale": float64(2000), "big": "9007199254740993", "tiers": []any{0.5, float64(2)}}
	for key, value := range want {
		if got := plain[key]; !equalJSONValue(got, value) {
			t.Fatalf("%s: %#v, want %#v", key, got, value)
		}
	}
	var typed struct {
		Big int64 `json:"big"`
	}
	if err := license.Metadata(&typed); err != nil || typed.Big != 9007199254740993 {
		t.Fatalf("typed: %+v %v", typed, err)
	}
}

func equalJSONValue(a, b any) bool {
	left, isList := a.([]any)
	right, _ := b.([]any)
	if !isList {
		return a == b
	}
	if len(left) != len(right) {
		return false
	}
	for index := range left {
		if left[index] != right[index] {
			return false
		}
	}
	return true
}

func TestLinksComeFromTheSrcOfTheCurrentDocument(t *testing.T) {
	server := newTestServer(t)
	server.setLinks(testLinks)
	storage := MemoryStorage()
	server.activated(t, server.config(storage)).Close()
	before := server.count(publicLinksPath)
	server.clock.advance(2 * testDay)
	cfg := server.config(storage)
	cfg.Server = "http://127.0.0.1:9"
	license, err := Load(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer license.Close()
	if err := license.Refresh(context.Background(), "manual"); err != nil {
		t.Fatal(err)
	}
	if server.count(publicLinksPath) <= before {
		t.Fatalf("links were not asked to the src: %d", server.count(publicLinksPath))
	}
}

func decodeStored(storage Storage) (*savedState, error) {
	stored, err := storage.Read(context.Background())
	if err != nil {
		return nil, err
	}
	return decodeState(stored.Data, testProduct)
}
