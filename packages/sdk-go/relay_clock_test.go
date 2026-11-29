package marquekey

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"slices"
	"testing"
)

func fingerprintOfToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func recentReqsOf(t *testing.T, storage Storage) []string {
	t.Helper()
	memory := savedOf(t, storage)["memory"].(map[string]any)
	recent := []string{}
	if entries, ok := memory["recentReqs"].([]any); ok {
		for _, entry := range entries {
			recent = append(recent, fmt.Sprint(entry))
		}
	}
	return recent
}

func TestRelayCheckInsKeepTheExportedRequestInRecentReqs(t *testing.T) {
	server := newTestServer(t)
	relay := startFakeRelay(t, server)
	relay.isReady = true
	storage := MemoryStorage()
	license := relayedLicense(t, server, relay, storage)
	if err := license.Activate(context.Background(), testLicenseKey); err != nil {
		t.Fatal(err)
	}
	if err := license.Refresh(context.Background(), ""); err != nil {
		t.Fatal(err)
	}
	relay.keeps = relay.lastCall(t).request
	for range 8 {
		server.clock.advance(3600)
		if err := license.Refresh(context.Background(), ""); err != nil {
			t.Fatal(err)
		}
	}
	recent := recentReqsOf(t, storage)
	if !slices.Contains(recent, fingerprintOfToken(relay.keeps)) {
		t.Fatalf("the exported request left recentReqs after 8 hourly check-ins: %v", recent)
	}
	for _, call := range relay.calls[1:] {
		if call.request != relay.keeps && slices.Contains(recent, fingerprintOfToken(call.request)) {
			t.Fatalf("a request the relay did not keep entered recentReqs")
		}
	}
}

func TestARelayThatAnswersNoReqKeepsTheFingerprintOfEachRequest(t *testing.T) {
	server := newTestServer(t)
	relay := startFakeRelay(t, server)
	relay.isReady = true
	storage := MemoryStorage()
	license := relayedLicense(t, server, relay, storage)
	if err := license.Activate(context.Background(), testLicenseKey); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := license.Refresh(context.Background(), ""); err != nil {
			t.Fatal(err)
		}
	}
	recent := recentReqsOf(t, storage)
	for _, call := range relay.calls[len(relay.calls)-2:] {
		if !slices.Contains(recent, fingerprintOfToken(call.request)) {
			t.Fatalf("the request of an old relay is not in recentReqs: %v", recent)
		}
	}
}
