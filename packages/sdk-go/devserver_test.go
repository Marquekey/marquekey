//go:build marquekeydev

package marquekey_test

import (
	"bufio"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"marquekey.com/go"
	"marquekey.com/go/format"
)

type devServer struct {
	URL          string `json:"url"`
	Product      string `json:"product"`
	LicenseKey   string `json:"licenseKey"`
	DevPublicKey string `json:"devPublicKey"`
}

func startDevServer(t *testing.T, flags ...string) devServer {
	t.Helper()
	binary := build(t, "marquekey", "github.com/marquekey/marquekey/apps/cli/cmd/marquekey")
	args := append([]string{"dev", "--json", "--product", "prod_local", "--port", "0"}, flags...)
	command := exec.Command(binary, args...)
	command.Env = append(os.Environ(), "XDG_CONFIG_HOME="+filepath.Join(t.TempDir(), "config"), "NO_COLOR=1")
	stdout, err := command.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := command.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = command.Process.Signal(os.Interrupt)
		_ = command.Wait()
	})
	lines := bufio.NewScanner(stdout)
	for lines.Scan() {
		var event struct {
			Type string `json:"type"`
			devServer
		}
		if json.Unmarshal(lines.Bytes(), &event) == nil && event.Type == "ready" {
			go func() {
				for lines.Scan() {
				}
			}()
			return event.devServer
		}
	}
	t.Fatal("marquekey dev did not start")
	return devServer{}
}

func codeOf(err error) marquekey.ErrorCode {
	var failure *marquekey.Error
	if errors.As(err, &failure) {
		return failure.Code
	}
	return ""
}

func TestTakeoverAgainstTheDevelopmentServer(t *testing.T) {
	server := startDevServer(t, "--features", "sso,audit", "--limit", "seats=10")
	_, testRoot, _ := ed25519.GenerateKey(rand.Reader)
	publicKey, _ := format.EncodePublicKey(format.ModeTest, testRoot.Public().(ed25519.PublicKey))
	var offset atomic.Int64
	clock := func() time.Time { return time.Now().Add(time.Duration(offset.Load()) * time.Second) }
	ctx := context.Background()
	load := func(storage marquekey.Storage) *marquekey.License {
		license, err := marquekey.Load(ctx, marquekey.Config{
			Product: server.Product, PublicKeys: []string{publicKey}, DevPublicKey: server.DevPublicKey,
			Server: server.URL, Storage: storage, Clock: clock,
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(license.Close)
		return license
	}
	check := func(name string, license *marquekey.License, err error, want ...string) {
		t.Helper()
		got := []string{string(codeOf(err)), string(license.State()), license.ServerStatus(), license.ServerReason()}
		for i := range want {
			if got[i] != want[i] {
				t.Fatalf("%s: got %v, want %v", name, got, want)
			}
		}
	}

	original := marquekey.MemoryStorage()
	old := load(original)
	check("wrong key", old, old.Activate(ctx, "mk_lic_dev_wrong"), "invalid_license_key", "unlicensed")
	check("activate", old, old.Activate(ctx, server.LicenseKey), "", "valid", "active")
	if !old.Has("sso") {
		t.Fatal("the dev license has sso")
	}

	record, _ := original.Read(ctx)
	copied := marquekey.MemoryStorage()
	_ = copied.Write(ctx, record)
	restored := load(copied)
	check("mark restored", restored, restored.MarkRestored(ctx), "", "paused")
	check("restored refresh", restored, restored.Refresh(ctx, "manual"), "takeover_required", "paused", "active", "epoch_conflict")
	check("old copy still active", old, old.Refresh(ctx, "manual"), "", "valid", "active")

	offset.Add(1)
	check("confirm takeover", restored, restored.ConfirmTakeover(ctx), "", "valid", "active", "")
	check("old copy superseded", old, old.Refresh(ctx, "manual"), "", "unlicensed", "revoked", "superseded")

	offset.Add(1)
	check("take it back", old, old.ConfirmTakeover(ctx), "", "valid", "active", "")
	check("restored copy superseded", restored, restored.Refresh(ctx, "manual"), "", "unlicensed", "revoked", "superseded")
	check("deactivate", old, old.Deactivate(ctx), "", "unlicensed")
}

func TestAnEmptyPublicKeyActivatesWithTheDevelopmentRoot(t *testing.T) {
	server := startDevServer(t, "--features", "sso")
	ctx := context.Background()
	license, err := marquekey.Load(ctx, marquekey.Config{
		Product: server.Product, PublicKeys: []string{""}, DevPublicKey: server.DevPublicKey,
		Server: server.URL, Storage: marquekey.MemoryStorage(),
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(license.Close)
	if err := license.Activate(ctx, server.LicenseKey); err != nil || license.State() != marquekey.StateValid || !license.Has("sso") {
		t.Fatalf("activate %v state %s", err, license.State())
	}
	if err := license.Refresh(ctx, "manual"); err != nil || license.ServerStatus() != "active" {
		t.Fatalf("refresh %v status %s", err, license.ServerStatus())
	}
}
