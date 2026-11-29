package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"
	"time"

	"marquekey.com/go/format"
)

type config struct {
	RelayID              string      `json:"relayId"`
	ProductID            string      `json:"productId"`
	Mode                 string      `json:"mode"`
	DocumentMode         format.Mode `json:"documentMode"`
	LicenseIDs           []string    `json:"licenseIds"`
	PublicKey            string      `json:"publicKey"`
	Roots                []string    `json:"roots"`
	RenewSeconds         int64       `json:"renewSeconds"`
	WarnSeconds          int64       `json:"warnSeconds"`
	RequestMaxAgeSeconds int64       `json:"requestMaxAgeSeconds"`
	MaxInstances         int         `json:"maxInstances"`
	BatchMaxRequests     int         `json:"batchMaxRequests"`
}

func (c config) validate() error {
	isComplete := c.RelayID != "" && c.ProductID != "" && len(c.Roots) > 0 && c.PublicKey != ""
	isTimed := c.RenewSeconds > 0 && c.WarnSeconds > 0 && c.RequestMaxAgeSeconds > 0
	if !isComplete || !isTimed || c.MaxInstances <= 0 || c.BatchMaxRequests <= 0 {
		return errors.New("the relay config is incomplete: download it again from the license server")
	}
	return nil
}

func (c config) serves(license string) bool {
	return len(c.LicenseIDs) == 0 || slices.Contains(c.LicenseIDs, license)
}

func publicKeyOf(key ed25519.PrivateKey) string {
	return base64.RawURLEncoding.EncodeToString(key.Public().(ed25519.PublicKey))
}

func runInit(parsed options, stdout io.Writer) error {
	state := &store{dir: parsed.state}
	key, err := state.readKey()
	if errors.Is(err, os.ErrNotExist) {
		if err := state.prepare(time.Now().Unix()); err != nil {
			return err
		}
		_, created, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			return err
		}
		if err := state.writeKey(created); err != nil {
			return err
		}
		key = created
	} else if err != nil {
		return err
	}
	fmt.Fprintln(stdout, publicKeyOf(key))
	return nil
}

func runConfigure(parsed options, stdout io.Writer) error {
	if parsed.argument == "" {
		return errors.New("the config file is required")
	}
	state := &store{dir: parsed.state}
	key, err := state.readKey()
	if err != nil {
		return err
	}
	data, err := os.ReadFile(parsed.argument)
	if err != nil {
		return err
	}
	var received config
	if err := json.Unmarshal(data, &received); err != nil {
		return fmt.Errorf("the config file is not valid: %w", err)
	}
	if err := received.validate(); err != nil {
		return err
	}
	if received.PublicKey != publicKeyOf(key) {
		return errors.New("the config belongs to another relay: its public key is not the key of this state folder")
	}
	err = state.locked(func() error {
		if err := state.writeJSON(state.configPath(), received); err != nil {
			return err
		}
		stored, err := state.meta()
		if err != nil {
			return err
		}
		stored.UnknownRootBundles = 0
		return state.saveMeta(stored)
	})
	if err != nil {
		return err
	}
	fmt.Fprintf(stdout, "configured %s\n", received.RelayID)
	return nil
}
