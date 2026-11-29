package auth

import (
	"errors"
	"path/filepath"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/output"
	"github.com/marquekey/marquekey/apps/cli/internal/profiles"

	"github.com/zalando/go-keyring"
)

type Keyring interface {
	Set(service string, user string, secret string) error
	Get(service string, user string) (string, error)
	Delete(service string, user string) error
}

type systemKeyring struct{}

func (systemKeyring) Set(service string, user string, secret string) error {
	return keyring.Set(service, user, secret)
}

func (systemKeyring) Get(service string, user string) (string, error) {
	return keyring.Get(service, user)
}

func (systemKeyring) Delete(service string, user string) error {
	return keyring.Delete(service, user)
}

var DefaultKeyring Keyring = systemKeyring{}

type Credentials struct {
	Service string
	Prefix  string
	Store   profiles.Store
	Keyring Keyring
	Timeout time.Duration
}

type credentialsFile struct {
	Version int               `json:"version"`
	Tokens  map[string]string `json:"tokens"`
}

var errKeychainTimeout = errors.New("the keychain did not answer")

func (c Credentials) path() string {
	return filepath.Join(c.Store.Dir, "credentials.json")
}

func (c Credentials) withTimeout(call func() (string, error)) (string, error) {
	type answer struct {
		value string
		err   error
	}
	done := make(chan answer, 1)
	go func() {
		value, err := call()
		done <- answer{value, err}
	}()
	timeout := c.Timeout
	if timeout == 0 {
		timeout = 3 * time.Second
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case result := <-done:
		return result.value, result.err
	case <-timer.C:
		return "", errKeychainTimeout
	}
}

func (c Credentials) readFile() (*credentialsFile, error) {
	file := &credentialsFile{Version: 1, Tokens: map[string]string{}}
	if _, err := c.Store.ReadJSON(c.path(), file, &file.Version); err != nil {
		return nil, err
	}
	if file.Tokens == nil {
		file.Tokens = map[string]string{}
	}
	return file, nil
}

func (c Credentials) Save(profile string, token string) (string, error) {
	if c.Keyring != nil {
		_, err := c.withTimeout(func() (string, error) { return "", c.Keyring.Set(c.Service, profile, token) })
		if err == nil {
			return profiles.StorageKeychain, nil
		}
	}
	file, err := c.readFile()
	if err != nil {
		return "", err
	}
	file.Tokens[profile] = token
	if err := c.Store.WriteJSON(c.path(), file); err != nil {
		return "", err
	}
	return profiles.StorageFile, nil
}

func (c Credentials) Load(profile string, storage string) (string, error) {
	missing := &output.Error{Code: "credential_missing", Message: "no credential is saved for the profile " + profile}
	if storage == profiles.StorageFile {
		file, err := c.readFile()
		if err != nil {
			return "", err
		}
		if token := file.Tokens[profile]; token != "" {
			return token, nil
		}
		return "", missing
	}
	if c.Keyring == nil {
		return "", missing
	}
	token, err := c.withTimeout(func() (string, error) { return c.Keyring.Get(c.Service, profile) })
	if errors.Is(err, errKeychainTimeout) {
		missing.Message = "the keychain did not answer; unlock it or use " + c.Prefix + "TOKEN"
		return "", missing
	}
	if err != nil || token == "" {
		return "", missing
	}
	return token, nil
}

func (c Credentials) Delete(profile string, storage string) error {
	if storage == profiles.StorageKeychain && c.Keyring != nil {
		_, err := c.withTimeout(func() (string, error) { return "", c.Keyring.Delete(c.Service, profile) })
		if errors.Is(err, errKeychainTimeout) {
			return &output.Error{Code: "credential_missing", Message: "the keychain did not answer, so the token of " + profile + " is still in it; unlock it and try again"}
		}
		return nil
	}
	file, err := c.readFile()
	if err != nil {
		return err
	}
	if _, ok := file.Tokens[profile]; !ok {
		return nil
	}
	delete(file.Tokens, profile)
	return c.Store.WriteJSON(c.path(), file)
}
