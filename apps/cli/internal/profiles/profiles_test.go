package profiles

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/output"
)

func env(values map[string]string) func(string) string {
	return func(name string) string { return values[name] }
}

func TestFilesLiveInTheXDGOrWindowsFolders(t *testing.T) {
	linux, _ := Locate("acmectl", env(map[string]string{"HOME": "/home/ana"}), "linux")
	if linux.Dir != "/home/ana/.config/acmectl" || linux.CacheDir != "/home/ana/.cache/acmectl" {
		t.Errorf("linux = %+v", linux)
	}
	xdg, _ := Locate("marquekey", env(map[string]string{"HOME": "/h", "XDG_CONFIG_HOME": "/x/config", "XDG_CACHE_HOME": "/x/cache"}), "darwin")
	if xdg.Dir != "/x/config/marquekey" || xdg.CacheDir != "/x/cache/marquekey" {
		t.Errorf("xdg = %+v", xdg)
	}
	windows, _ := Locate("marquekey", env(map[string]string{"APPDATA": `C:\Users\ana\AppData\Roaming`, "LOCALAPPDATA": `C:\Users\ana\AppData\Local`}), "windows")
	if windows.Dir != filepath.Join(`C:\Users\ana\AppData\Roaming`, "marquekey") || windows.CacheDir != filepath.Join(`C:\Users\ana\AppData\Local`, "marquekey", "cache") {
		t.Errorf("windows = %+v", windows)
	}
}

func TestTheConfigIsWrittenOnlyForTheOwner(t *testing.T) {
	store := Store{Dir: filepath.Join(t.TempDir(), "marquekey"), GOOS: "linux"}
	config := &Config{Version: 1, Current: "p", Profiles: map[string]*Profile{"p": {URL: "https://panel.acme.dev", CreatedAt: time.Unix(0, 0).UTC()}}}
	if err := store.Save(config); err != nil {
		t.Fatal(err)
	}
	info, _ := os.Stat(store.ConfigPath())
	folder, _ := os.Stat(store.Dir)
	if info.Mode().Perm() != 0o600 || folder.Mode().Perm() != 0o700 {
		t.Fatalf("file %v folder %v", info.Mode().Perm(), folder.Mode().Perm())
	}
	loaded, err := store.Load()
	if err != nil || loaded.Profiles["p"].URL != "https://panel.acme.dev" {
		t.Fatalf("loaded %+v %v", loaded, err)
	}
}

func TestAFileOthersCanReadIsRefusedExceptOnWindows(t *testing.T) {
	store := Store{Dir: t.TempDir(), GOOS: "linux"}
	if err := os.WriteFile(store.ConfigPath(), []byte(`{"version":1,"profiles":{}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(store.ConfigPath(), 0o644); err != nil {
		t.Fatal(err)
	}
	_, err := store.Load()
	typed, ok := output.As[*output.Error](err)
	if !ok || typed.Code != "credential_invalid" || typed.ExitCode() != 3 || typed.Next[0].Command != "chmod 600 "+store.ConfigPath() {
		t.Fatalf("err = %v", err)
	}
	store.GOOS = "windows"
	if _, err := store.Load(); err != nil {
		t.Fatalf("windows: %v", err)
	}
}

func TestAnUnknownVersionIsAnErrorAndIsNotRewritten(t *testing.T) {
	store := Store{Dir: t.TempDir(), GOOS: "linux"}
	_ = os.WriteFile(store.ConfigPath(), []byte(`{"version":2}`), 0o600)
	_, err := store.Load()
	if typed, ok := output.As[*output.Error](err); !ok || typed.Code != "incompatible_cli" {
		t.Fatalf("err = %v", err)
	}
	data, _ := os.ReadFile(store.ConfigPath())
	if string(data) != `{"version":2}` {
		t.Fatal("the file was rewritten")
	}
}

func TestTheCacheExpires(t *testing.T) {
	store := Store{CacheDir: t.TempDir(), GOOS: "linux"}
	now := time.Now()
	store.CachePut(CacheKey("brand", "https://panel.acme.dev"), now, map[string]string{"productName": "Acme"})
	var value map[string]string
	if !store.CacheGet(CacheKey("brand", "https://panel.acme.dev"), time.Hour, now.Add(30*time.Minute), &value) || value["productName"] != "Acme" {
		t.Fatal("fresh entry missing")
	}
	if store.CacheGet(CacheKey("brand", "https://panel.acme.dev"), time.Hour, now.Add(2*time.Hour), &value) {
		t.Fatal("stale entry returned")
	}
}
