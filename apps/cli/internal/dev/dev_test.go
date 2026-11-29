package dev

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/output"

	"marquekey.com/go/format"
)

const product = "prod_dev_test"

func newApp(t *testing.T, config string) *app.App {
	t.Helper()
	env := map[string]string{"XDG_CONFIG_HOME": config, "XDG_CACHE_HOME": t.TempDir()}
	stdout, stderr := &bytes.Buffer{}, &bytes.Buffer{}
	return &app.App{Name: "marquekey", Getenv: func(name string) string { return env[name] }, Now: time.Now, Stdout: stdout, Stderr: stderr, Out: &output.Printer{Stdout: stdout, Stderr: stderr}}
}

func publicKey(t *testing.T) []byte {
	t.Helper()
	_, public, err := format.GenerateSigningKey()
	if err != nil {
		t.Fatal(err)
	}
	raw, err := base64.RawURLEncoding.DecodeString(public)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func instanceKey(t *testing.T) ([]byte, string) {
	t.Helper()
	public := publicKey(t)
	jkt, err := format.Thumbprint(public)
	if err != nil {
		t.Fatal(err)
	}
	return public, jkt
}

func otherRoot(t *testing.T, mode format.Mode) string {
	t.Helper()
	public := publicKey(t)
	encoded, err := format.EncodePublicKey(mode, public)
	if err != nil {
		t.Fatal(err)
	}
	return encoded
}

func codeOf(err error) string {
	var formatErr *format.Error
	if errors.As(err, &formatErr) {
		return string(formatErr.Code)
	}
	if typed, ok := output.As[*output.Error](err); ok {
		return typed.Code
	}
	return ""
}

func defaults(instance string) Options {
	return Options{Product: product, Plan: "plan_dev", Expires: "7d", Grace: "7d", Term: format.TermSubscription, State: StateValid, Instance: instance}
}

func TestTheRootIsCreatedOncePerMachineWithOwnerOnlyPermissions(t *testing.T) {
	config := t.TempDir()
	first, err := OpenRoot(newApp(t, config))
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(filepath.Join(config, "marquekey", RootFileName))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("root file: %v %v", info, err)
	}
	if !first.Created || !strings.HasPrefix(first.PublicKey, "mk_pub_dev_") {
		t.Fatalf("first open: %+v", first)
	}
	second, err := OpenRoot(newApp(t, config))
	if err != nil || second.Created || second.PublicKey != first.PublicKey || second.issuerID != first.issuerID {
		t.Fatalf("second open: %+v %v", second, err)
	}
}

func TestTheRootAndItsIssuerAreCompositeSeeds(t *testing.T) {
	config := t.TempDir()
	root, err := OpenRoot(newApp(t, config))
	if err != nil {
		t.Fatal(err)
	}
	if len(root.PublicKey) != 2657 {
		t.Fatalf("mk_pub_dev_ has %d characters", len(root.PublicKey))
	}
	data, err := os.ReadFile(filepath.Join(config, "marquekey", RootFileName))
	if err != nil {
		t.Fatal(err)
	}
	saved := savedRoot{}
	if err := json.Unmarshal(data, &saved); err != nil {
		t.Fatal(err)
	}
	if len(saved.PrivateKey) != format.SeedLength || len(saved.Issuer.PrivateKey) != format.SeedLength {
		t.Fatalf("seeds of %d and %d characters", len(saved.PrivateKey), len(saved.Issuer.PrivateKey))
	}
	public, err := format.PublicKeyOf(saved.PrivateKey)
	if err != nil || "mk_pub_dev_"+public != root.PublicKey {
		t.Fatalf("the public key is not the one of the seed: %v", err)
	}
	raw, err := base64.RawURLEncoding.DecodeString(public)
	if err != nil {
		t.Fatal(err)
	}
	if kid, err := format.Thumbprint(raw); err != nil || kid != root.kid {
		t.Fatalf("kid %q, want the thumbprint %q: %v", root.kid, kid, err)
	}
}

func TestARuntimeWithoutMLDSAKeepsTheRootAndNamesTheRuntime(t *testing.T) {
	config := t.TempDir()
	if _, err := OpenRoot(newApp(t, config)); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(config, "marquekey", RootFileName)
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	checkRuntime = func() error {
		return &format.Error{Code: format.ErrInvalidConfig, Cause: format.CauseRuntimeWithoutMLDSA}
	}
	t.Cleanup(func() { checkRuntime = format.CheckRuntime })
	empty := t.TempDir()
	for _, dir := range []string{config, empty} {
		_, err := OpenRoot(newApp(t, dir))
		typed, ok := output.As[*output.Error](err)
		if !ok || typed.Code != "local_error" || len(typed.Next) != 1 || typed.Next[0].Reason != format.RuntimeWithoutMLDSANextStep || typed.Next[0].Command != "" {
			t.Fatalf("runtime without ML-DSA: %+v", err)
		}
	}
	after, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatalf("the root changed: %v", err)
	}
	if _, err := os.Stat(filepath.Join(empty, "marquekey", RootFileName)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("a root was created: %v", err)
	}
}

func TestADamagedOrExposedRootIsRejected(t *testing.T) {
	config := t.TempDir()
	if _, err := OpenRoot(newApp(t, config)); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(config, "marquekey", RootFileName)
	if err := os.Chmod(path, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := OpenRoot(newApp(t, config)); codeOf(err) != "credential_invalid" {
		t.Fatalf("exposed root: %v", err)
	}
	if err := os.Chmod(path, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(`{"version":1,"publicKey":"mk_pub_dev_x","privateKey":"x","issuer":{"id":"iss_x","privateKey":"x"}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := OpenRoot(newApp(t, config)); codeOf(err) != "local_error" {
		t.Fatalf("damaged root: %v", err)
	}
}

func TestADevBundleVerifiesOnlyWithTheDevRootInTheDevelopmentBuild(t *testing.T) {
	root, err := OpenRoot(newApp(t, t.TempDir()))
	if err != nil {
		t.Fatal(err)
	}
	_, instance := instanceKey(t)
	options := defaults(instance)
	options.Features, options.Limits, options.Meta = []string{"sso", "audit"}, []string{"seats=10"}, `{"tier":"gold"}`
	now := time.Now().Unix()
	signed, err := root.Sign(options, now)
	if err != nil {
		t.Fatal(err)
	}
	result, err := format.VerifyBundle(signed.Bundle, format.BundleOptions{Product: product, Roots: []string{otherRoot(t, format.ModeTest)}, DevRoot: root.PublicKey, Instance: instance, Now: now})
	if !devBuild {
		if codeOf(err) != string(format.ErrUnknownRoot) {
			t.Fatalf("default build must ignore the dev root: %v", err)
		}
	} else if err != nil || result.Status != format.StatusValid || result.Limits["seats"] != 10 || len(result.Features) != 2 || result.License.Mod != format.ModeDev {
		t.Fatalf("dev build: %+v %v", result, err)
	}
	for _, mode := range []format.Mode{format.ModeTest, format.ModeLive} {
		_, err := format.VerifyBundle(signed.Bundle, format.BundleOptions{Product: product, Roots: []string{otherRoot(t, mode)}, Instance: instance, Now: now})
		if codeOf(err) != string(format.ErrUnknownRoot) {
			t.Fatalf("%s roots must give unknown_root, got %v", mode, err)
		}
	}
	other, err := OpenRoot(newApp(t, t.TempDir()))
	if err != nil {
		t.Fatal(err)
	}
	_, err = format.VerifyBundle(signed.Bundle, format.BundleOptions{Product: product, Roots: []string{otherRoot(t, format.ModeTest)}, DevRoot: other.PublicKey, Instance: instance, Now: now})
	if codeOf(err) != string(format.ErrUnknownRoot) {
		t.Fatalf("another machine's dev root must give unknown_root, got %v", err)
	}
}

func TestStateFlagSignsDatesThatGiveThatState(t *testing.T) {
	if !devBuild {
		t.Skip("needs the development build (-tags marquekeydev)")
	}
	root, err := OpenRoot(newApp(t, t.TempDir()))
	if err != nil {
		t.Fatal(err)
	}
	_, instance := instanceKey(t)
	now := time.Now().Unix()
	for state, want := range map[string]format.Status{StateValid: format.StatusValid, StateGrace: format.StatusGrace, StateExpired: format.StatusExpired} {
		options := defaults(instance)
		options.State, options.Expires = state, "30d"
		signed, err := root.Sign(options, now)
		if err != nil {
			t.Fatal(err)
		}
		result, err := format.VerifyBundle(signed.Bundle, format.BundleOptions{Product: product, Roots: []string{otherRoot(t, format.ModeLive)}, DevRoot: root.PublicKey, Instance: instance, Now: now})
		if err != nil || result.Status != want || result.GraceUntil != signed.GraceUntil {
			t.Fatalf("%s: %+v %v", state, result, err)
		}
		if want == format.StatusExpired && result.Reason != format.ReasonDocumentExpired {
			t.Fatalf("expired reason: %s", result.Reason)
		}
	}
}

func TestInvalidFlagsFailBeforeSigning(t *testing.T) {
	root, err := OpenRoot(newApp(t, t.TempDir()))
	if err != nil {
		t.Fatal(err)
	}
	_, instance := instanceKey(t)
	cases := map[string]func(*Options){
		"expires over 30 days":   func(o *Options) { o.Expires = "31d" },
		"expires without unit":   func(o *Options) { o.Expires = "7" },
		"grace state with 0":     func(o *Options) { o.State, o.Grace = StateGrace, "0s" },
		"revoked state":          func(o *Options) { o.State = StateRevoked },
		"unknown state":          func(o *Options) { o.State = "paused" },
		"unknown term":           func(o *Options) { o.Term = "monthly" },
		"limit without value":    func(o *Options) { o.Limits = []string{"seats"} },
		"negative limit":         func(o *Options) { o.Limits = []string{"seats=-1"} },
		"meta that is no object": func(o *Options) { o.Meta = `[1]` },
		"invalid feature":        func(o *Options) { o.Features = []string{"Not A Feature"} },
		"invalid instance":       func(o *Options) { o.Instance = "short" },
	}
	for name, change := range cases {
		options := defaults(instance)
		change(&options)
		if _, err := root.Sign(options, time.Now().Unix()); codeOf(err) != "invalid_flag" {
			t.Fatalf("%s: %v", name, err)
		}
	}
}

func TestTheInstanceIsReadFromTheSDKStorage(t *testing.T) {
	a, dir := newApp(t, t.TempDir()), t.TempDir()
	seed, public, err := format.GenerateSigningKey()
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := base64.RawURLEncoding.DecodeString(public)
	jkt, _ := format.Thumbprint(raw)
	state, _ := json.Marshal(map[string]any{"v": 1, "product": product, "identity": map[string]string{"seed": seed}})
	record, _ := json.Marshal(map[string]any{"version": 3, "data": string(state)})
	if err := os.WriteFile(filepath.Join(dir, storageFileName), record, 0o600); err != nil {
		t.Fatal(err)
	}
	instance, err := instanceFromStorage(a, dir, product)
	if err != nil || instance != jkt {
		t.Fatalf("instance %q %v", instance, err)
	}
	if _, err := instanceFromStorage(a, dir, "prod_other"); codeOf(err) != "local_error" {
		t.Fatalf("other product: %v", err)
	}
	if _, err := instanceFromStorage(a, t.TempDir(), product); codeOf(err) != "local_error" {
		t.Fatalf("missing storage: %v", err)
	}
}

func TestTheLicenseKeyIsDeterministicPerMachineAndProduct(t *testing.T) {
	config := t.TempDir()
	first, err := OpenRoot(newApp(t, config))
	if err != nil {
		t.Fatal(err)
	}
	again, err := OpenRoot(newApp(t, config))
	if err != nil {
		t.Fatal(err)
	}
	other, err := OpenRoot(newApp(t, t.TempDir()))
	if err != nil {
		t.Fatal(err)
	}
	key := first.LicenseKey(product)
	if !strings.HasPrefix(key, LicenseKeyPrefix) || key != again.LicenseKey(product) {
		t.Fatalf("keys of the same machine: %s %s", key, again.LicenseKey(product))
	}
	if key == first.LicenseKey("prod_other") || key == other.LicenseKey(product) {
		t.Fatalf("the key repeats across products or machines: %s", key)
	}
}
