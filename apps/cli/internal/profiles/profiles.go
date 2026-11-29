package profiles

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/output"
)

const (
	CredentialAPIKey     = "api_key"
	CredentialCLISession = "cli_session"
	StorageKeychain      = "keychain"
	StorageFile          = "file"
	IncompatibleCLI      = "cli"
	IncompatibleServer   = "server"
)

type Credential struct {
	Kind    string `json:"kind"`
	Storage string `json:"storage"`
	Prefix  string `json:"prefix"`
}

type Profile struct {
	URL            string     `json:"url"`
	Product        string     `json:"product,omitempty"`
	Mode           string     `json:"mode,omitempty"`
	Credential     Credential `json:"credential"`
	TLSFingerprint string     `json:"tlsFingerprint,omitempty"`
	Incompatible   *string    `json:"incompatible"`
	CreatedAt      time.Time  `json:"createdAt"`
}

type Config struct {
	Version  int                 `json:"version"`
	Current  string              `json:"current,omitempty"`
	Profiles map[string]*Profile `json:"profiles"`
}

type Store struct {
	Dir      string
	CacheDir string
	GOOS     string
}

func Locate(name string, getenv func(string) string, goos string) (Store, error) {
	home := getenv("HOME")
	if goos == "windows" {
		appData := getenv("APPDATA")
		localAppData := getenv("LOCALAPPDATA")
		if appData == "" || localAppData == "" {
			return Store{}, output.Fail("local_error", "APPDATA and LOCALAPPDATA must be set")
		}
		return Store{Dir: filepath.Join(appData, name), CacheDir: filepath.Join(localAppData, name, "cache"), GOOS: goos}, nil
	}
	config := getenv("XDG_CONFIG_HOME")
	cache := getenv("XDG_CACHE_HOME")
	if (config == "" || cache == "") && home == "" {
		return Store{}, output.Fail("local_error", "HOME is not set")
	}
	if config == "" {
		config = filepath.Join(home, ".config")
	}
	if cache == "" {
		cache = filepath.Join(home, ".cache")
	}
	return Store{Dir: filepath.Join(config, name), CacheDir: filepath.Join(cache, name), GOOS: goos}, nil
}

func (s Store) ConfigPath() string {
	return filepath.Join(s.Dir, "config.json")
}

func (s Store) CheckPermissions(path string) error {
	if s.GOOS == "windows" {
		return nil
	}
	info, err := os.Stat(path)
	if err != nil {
		return nil
	}
	if info.Mode().Perm()&0o077 != 0 {
		return &output.Error{
			Code:    "credential_invalid",
			Message: path + " can be read by other users of this computer",
			Next:    []output.Next{{Command: "chmod 600 " + path, Reason: "only you can read it"}},
		}
	}
	return nil
}

func (s Store) ReadJSON(path string, into any, version *int) (bool, error) {
	if err := s.CheckPermissions(path); err != nil {
		return false, err
	}
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, output.Internal(err)
	}
	if err := json.Unmarshal(data, into); err != nil {
		return false, output.Fail("local_error", "%s is not valid JSON: %v", path, err)
	}
	if *version != 1 {
		return false, output.Fail("incompatible_cli", "%s has version %d, which this CLI does not know; update the CLI", path, *version)
	}
	return true, nil
}

func (s Store) WriteJSON(path string, value any) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return output.Internal(err)
	}
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return output.Internal(err)
	}
	temporary, err := os.CreateTemp(filepath.Dir(path), ".tmp-*")
	if err != nil {
		return output.Internal(err)
	}
	defer os.Remove(temporary.Name())
	if err := temporary.Chmod(0o600); err != nil && s.GOOS != "windows" {
		temporary.Close()
		return output.Internal(err)
	}
	if _, err := temporary.Write(append(data, '\n')); err != nil {
		temporary.Close()
		return output.Internal(err)
	}
	if err := temporary.Close(); err != nil {
		return output.Internal(err)
	}
	if err := os.Rename(temporary.Name(), path); err != nil {
		return output.Internal(err)
	}
	return nil
}

func (s Store) Load() (*Config, error) {
	config := &Config{Version: 1, Profiles: map[string]*Profile{}}
	if _, err := s.ReadJSON(s.ConfigPath(), config, &config.Version); err != nil {
		return nil, err
	}
	if config.Profiles == nil {
		config.Profiles = map[string]*Profile{}
	}
	return config, nil
}

func (s Store) Save(config *Config) error {
	return s.WriteJSON(s.ConfigPath(), config)
}

func (c *Config) Names() []string {
	names := make([]string, 0, len(c.Profiles))
	for name := range c.Profiles {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

func (c *Config) ByURL(origin string) (string, *Profile) {
	for _, name := range c.Names() {
		if c.Profiles[name].URL == origin {
			return name, c.Profiles[name]
		}
	}
	return "", nil
}

type cacheEntry struct {
	Version  int             `json:"version"`
	StoredAt time.Time       `json:"storedAt"`
	Value    json.RawMessage `json:"value"`
}

func (s Store) cachePath(key string) string {
	return filepath.Join(s.CacheDir, key+".json")
}

func (s Store) CacheGet(key string, maxAge time.Duration, now time.Time, into any) bool {
	data, err := os.ReadFile(s.cachePath(key))
	if err != nil {
		return false
	}
	var entry cacheEntry
	if json.Unmarshal(data, &entry) != nil || entry.Version != 1 || now.Sub(entry.StoredAt) > maxAge || now.Before(entry.StoredAt) {
		return false
	}
	return json.Unmarshal(entry.Value, into) == nil
}

func (s Store) CachePut(key string, now time.Time, value any) {
	encoded, err := json.Marshal(value)
	if err != nil {
		return
	}
	_ = s.WriteJSON(s.cachePath(key), cacheEntry{Version: 1, StoredAt: now, Value: encoded})
}

func CacheKey(kind string, parts ...string) string {
	sum := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	return kind + "-" + hex.EncodeToString(sum[:8])
}
