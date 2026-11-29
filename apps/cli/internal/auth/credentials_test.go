package auth

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/output"
	"github.com/marquekey/marquekey/apps/cli/internal/profiles"
)

type fakeKeyring struct {
	values map[string]string
	block  chan struct{}
	fail   bool
}

func (k *fakeKeyring) Set(service, user, secret string) error {
	if k.fail {
		return errors.New("no secret service")
	}
	if k.block != nil {
		<-k.block
	}
	k.values[service+"/"+user] = secret
	return nil
}

func (k *fakeKeyring) Get(service, user string) (string, error) {
	if k.block != nil {
		<-k.block
	}
	return k.values[service+"/"+user], nil
}

func (k *fakeKeyring) Delete(service, user string) error {
	if k.block != nil {
		<-k.block
	}
	delete(k.values, service+"/"+user)
	return nil
}

func TestTokensGoToTheKeychainWhenThereIsOne(t *testing.T) {
	keyring := &fakeKeyring{values: map[string]string{}}
	creds := Credentials{Service: "marquekey", Prefix: "MARQUEKEY_", Store: profiles.Store{Dir: t.TempDir(), GOOS: "linux"}, Keyring: keyring}
	storage, err := creds.Save("prod", "mk_sk_test_secret")
	if err != nil || storage != profiles.StorageKeychain || keyring.values["marquekey/prod"] != "mk_sk_test_secret" {
		t.Fatalf("storage %q, %v", storage, err)
	}
	if _, err := os.Stat(filepath.Join(creds.Store.Dir, "credentials.json")); err == nil {
		t.Fatal("the token was also written to a file")
	}
	token, err := creds.Load("prod", storage)
	if err != nil || token != "mk_sk_test_secret" {
		t.Fatalf("token %q %v", token, err)
	}
}

func TestWithoutAKeychainTheTokenGoesToAFileOnlyTheOwnerReads(t *testing.T) {
	creds := Credentials{Service: "marquekey", Store: profiles.Store{Dir: t.TempDir(), GOOS: "linux"}, Keyring: &fakeKeyring{fail: true}}
	storage, err := creds.Save("prod", "mk_cs_secret")
	if err != nil || storage != profiles.StorageFile {
		t.Fatalf("storage %q %v", storage, err)
	}
	path := filepath.Join(creds.Store.Dir, "credentials.json")
	info, _ := os.Stat(path)
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v", info.Mode().Perm())
	}
	if token, err := creds.Load("prod", storage); err != nil || token != "mk_cs_secret" {
		t.Fatalf("token %q %v", token, err)
	}
	_ = os.Chmod(path, 0o644)
	_, err = creds.Load("prod", storage)
	if typed, ok := output.As[*output.Error](err); !ok || typed.Code != "credential_invalid" {
		t.Fatalf("err = %v", err)
	}
}

func TestAKeychainThatDoesNotAnswerTimesOut(t *testing.T) {
	keyring := &fakeKeyring{values: map[string]string{}, block: make(chan struct{})}
	defer close(keyring.block)
	creds := Credentials{Service: "marquekey", Prefix: "MARQUEKEY_", Store: profiles.Store{Dir: t.TempDir(), GOOS: "linux"}, Keyring: keyring, Timeout: 50 * time.Millisecond}
	started := time.Now()
	_, err := creds.Load("prod", profiles.StorageKeychain)
	typed, ok := output.As[*output.Error](err)
	if !ok || typed.Code != "credential_missing" || !strings.Contains(typed.Message, "unlock it or use MARQUEKEY_TOKEN") {
		t.Fatalf("err = %v", err)
	}
	if time.Since(started) > time.Second {
		t.Fatal("did not time out")
	}
}

func TestAKeychainThatDoesNotAnswerKeepsTheProfileOnLogout(t *testing.T) {
	keyring := &fakeKeyring{values: map[string]string{"marquekey/prod": "mk_sk_test_secret"}, block: make(chan struct{})}
	defer close(keyring.block)
	creds := Credentials{Service: "marquekey", Prefix: "MARQUEKEY_", Store: profiles.Store{Dir: t.TempDir(), GOOS: "linux"}, Keyring: keyring, Timeout: 50 * time.Millisecond}
	err := creds.Delete("prod", profiles.StorageKeychain)
	if typed, ok := output.As[*output.Error](err); !ok || typed.Code != "credential_missing" {
		t.Fatalf("err = %v", err)
	}
}
