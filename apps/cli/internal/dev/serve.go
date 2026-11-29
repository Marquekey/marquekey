package dev

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"path/filepath"
	"runtime"
	"strconv"
	"sync"

	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/dev/server"
	"github.com/marquekey/marquekey/apps/cli/internal/output"
	"github.com/marquekey/marquekey/apps/cli/internal/profiles"
)

const maxPort = 65535

type serveOptions struct {
	port                 int
	reset                bool
	instanceLimitReached bool
	serverDown           bool
	clockSkew            int64
}

type Ready struct {
	Type         string `json:"type"`
	URL          string `json:"url"`
	Product      string `json:"product"`
	LicenseKey   string `json:"licenseKey"`
	DevPublicKey string `json:"devPublicKey"`
	Activations  string `json:"activations"`
	RootCreated  bool   `json:"rootCreated"`
}

type requestLine struct {
	Type   string `json:"type"`
	Method string `json:"method"`
	Path   string `json:"path"`
	Status int    `json:"status"`
}

func fingerprint(options Options) string {
	data, _ := json.Marshal(options)
	digest := sha256.Sum256(data)
	return hex.EncodeToString(digest[:])
}

func runServer(ctx context.Context, a *app.App, options Options, serve serveOptions) error {
	product, err := resolveProduct(a)
	if err != nil {
		return err
	}
	options.Product = product
	isRevoked := options.State == StateRevoked
	if isRevoked {
		options.State = StateValid
	}
	parsed, err := parseLicense(options)
	if err != nil {
		return err
	}
	if serve.port < 0 || serve.port > maxPort {
		return invalidFlag("--port", "--port must be a number from 0 to %d", maxPort)
	}
	root, err := OpenRoot(a)
	if err != nil {
		return err
	}
	store, err := profiles.Locate(a.Name, a.Getenv, runtime.GOOS)
	if err != nil {
		return err
	}
	path := filepath.Join(store.Dir, server.FileName)
	if serve.reset {
		removed, err := server.Reset(path)
		if err != nil {
			return err
		}
		if removed {
			a.Out.Notice("Deleted the saved activations in %s.", path)
		}
	}
	var logging sync.Mutex
	local, err := server.Listen(server.Config{
		Product:    product,
		License:    LicenseID,
		LicenseKey: root.LicenseKey(product),
		Settings:   fingerprint(options) + strconv.FormatBool(isRevoked),
		Lifetime:   parsed.life,
		Sign: func(instance string, source string, now int64) (string, error) {
			signing := options
			signing.Instance, signing.Source = instance, source
			signed, err := root.Sign(signing, now)
			if err != nil {
				return "", err
			}
			return signed.Bundle, nil
		},
		Revoked:              isRevoked,
		InstanceLimitReached: serve.instanceLimitReached,
		ServerDown:           serve.serverDown,
		ClockSkew:            serve.clockSkew,
		Store:                store,
		Path:                 path,
		Now:                  a.Now,
		OnRequest: func(method string, path string, status int) {
			logging.Lock()
			defer logging.Unlock()
			a.Out.Event(requestLine{Type: "request", Method: method, Path: path, Status: status})
			a.Out.Notice("%s %s %d", method, path, status)
		},
	}, serve.port)
	if errors.Is(err, server.ErrPortInUse) {
		return (&output.Error{Code: "local_error", Message: "port " + strconv.Itoa(serve.port) + " is already in use"}).
			WithNext(output.Next{Command: a.Name + " dev --port <port>", Reason: "start the local server on another port"})
	}
	if err != nil {
		return err
	}
	ready := Ready{
		Type: "ready", URL: local.URL, Product: product, LicenseKey: root.LicenseKey(product),
		DevPublicKey: root.PublicKey, Activations: path, RootCreated: root.Created,
	}
	if root.Created {
		a.Out.Notice("Created the development root in %s; it never leaves this computer.", root.Path)
	}
	announce(a, ready, serve, isRevoked)
	if err := local.Serve(ctx); err != nil {
		return err
	}
	ready.Type = "stopped"
	a.Out.Result(ready)
	return nil
}

func announce(a *app.App, ready Ready, serve serveOptions, isRevoked bool) {
	a.Out.Event(ready)
	a.Out.Human("Local license server on %s (this computer only)", ready.URL)
	a.Out.Human("Product:      %s", ready.Product)
	a.Out.Human("License key:  %s", ready.LicenseKey)
	a.Out.Human("devPublicKey: %s (development builds only)", ready.DevPublicKey)
	a.Out.Human("Activations:  %s", ready.Activations)
	simulated := []struct {
		isOn bool
		text string
	}{
		{serve.instanceLimitReached, "new activations answer instance_limit_reached"},
		{serve.serverDown, "every instance request answers 503"},
		{isRevoked, "refresh and heartbeat answer revoked"},
		{serve.clockSkew != 0, "the server clock is shifted by " + strconv.FormatInt(serve.clockSkew, 10) + "s"},
	}
	for _, entry := range simulated {
		if entry.isOn {
			a.Out.Human("Simulating:   %s", entry.text)
		}
	}
	a.Out.Notice("Press Ctrl+C to stop.")
}
