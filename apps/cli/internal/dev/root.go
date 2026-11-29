package dev

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"path/filepath"
	"runtime"

	"github.com/marquekey/marquekey/apps/cli/internal/app"
	"github.com/marquekey/marquekey/apps/cli/internal/dev/server"
	"github.com/marquekey/marquekey/apps/cli/internal/output"
	"github.com/marquekey/marquekey/apps/cli/internal/profiles"

	"marquekey.com/go/format"
)

const (
	RootFileName        = "dev-root.json"
	LicenseKeyPrefix    = "mk_lic_dev_"
	certificateLifetime = 365 * day
	certificateGrace    = 30 * day
	maxActivations      = 1_000_000
)

type savedIssuer struct {
	ID         string `json:"id"`
	PrivateKey string `json:"privateKey"`
}

type savedRoot struct {
	Version    int         `json:"version"`
	PublicKey  string      `json:"publicKey"`
	PrivateKey string      `json:"privateKey"`
	Issuer     savedIssuer `json:"issuer"`
}

type Root struct {
	Path      string
	PublicKey string
	Created   bool
	key       *format.SeedKey
	seed      []byte
	kid       string
	issuerID  string
	issuerKey *format.SeedKey
}

func decodeSeed(text string) (*format.SeedKey, bool) {
	key, err := format.ParseSeed(text)
	return key, err == nil
}

func generateSeed() (string, error) {
	seed, _, err := format.GenerateSigningKey()
	return seed, err
}

var checkRuntime = format.CheckRuntime

func runtimeWithoutMLDSA() *output.Error {
	return (&output.Error{Code: "local_error", Message: "this runtime has no ML-DSA-65, so the development root cannot sign"}).
		WithNext(output.Next{Reason: format.RuntimeWithoutMLDSANextStep})
}

func damaged(path string) *output.Error {
	return (&output.Error{Code: "local_error", Message: path + " is damaged"}).
		WithNext(output.Next{Command: "rm " + path, Reason: "a new development root is created on the next use; update devPublicKey in your project"})
}

func newRoot(path string, saved savedRoot) (*Root, error) {
	key, ok := decodeSeed(saved.PrivateKey)
	if !ok {
		return nil, damaged(path)
	}
	issuerKey, ok := decodeSeed(saved.Issuer.PrivateKey)
	if !ok {
		return nil, damaged(path)
	}
	public := key.PublicKeyBytes()
	encoded, err := format.EncodePublicKey(format.ModeDev, public)
	if err != nil || encoded != saved.PublicKey {
		return nil, damaged(path)
	}
	kid, err := format.Thumbprint(public)
	if err != nil {
		return nil, damaged(path)
	}
	seed, err := base64.RawURLEncoding.DecodeString(saved.PrivateKey)
	if err != nil {
		return nil, damaged(path)
	}
	return &Root{Path: path, PublicKey: encoded, key: key, seed: seed, kid: kid, issuerID: saved.Issuer.ID, issuerKey: issuerKey}, nil
}

func OpenRoot(a *app.App) (*Root, error) {
	if checkRuntime() != nil {
		return nil, runtimeWithoutMLDSA()
	}
	store, err := profiles.Locate(a.Name, a.Getenv, runtime.GOOS)
	if err != nil {
		return nil, err
	}
	path := filepath.Join(store.Dir, RootFileName)
	saved := savedRoot{}
	found, err := store.ReadJSON(path, &saved, &saved.Version)
	if err != nil {
		return nil, err
	}
	if found {
		return newRoot(path, saved)
	}
	rootSeed, err := generateSeed()
	if err != nil {
		return nil, output.Internal(err)
	}
	issuerSeed, err := generateSeed()
	if err != nil {
		return nil, output.Internal(err)
	}
	key, _ := decodeSeed(rootSeed)
	public, err := format.EncodePublicKey(format.ModeDev, key.PublicKeyBytes())
	if err != nil {
		return nil, output.Internal(err)
	}
	saved = savedRoot{
		Version:    1,
		PublicKey:  public,
		PrivateKey: rootSeed,
		Issuer:     savedIssuer{ID: server.RandomID("iss"), PrivateKey: issuerSeed},
	}
	if err := store.WriteJSON(path, saved); err != nil {
		return nil, err
	}
	root, err := newRoot(path, saved)
	if err != nil {
		return nil, err
	}
	root.Created = true
	return root, nil
}

func (r *Root) certificate(product string, now int64) (string, error) {
	jwk, err := format.PublicKeyToJWK(r.issuerKey.PublicKeyBytes())
	if err != nil {
		return "", err
	}
	return format.SignCertificate(format.CertificateClaims{
		Iss: r.kid, Sub: r.issuerID, Aud: product, Mod: format.ModeDev, Cnf: format.CertificateCnf{JWK: jwk},
		Iat: now, Nbf: now - day, Exp: now + certificateLifetime, Grace: certificateGrace,
		Cap: []string{format.CapabilityLicenseIssue}, Features: []string{"*"}, Limits: map[string]int64{},
		Mdl: MaxLifetime, Mac: maxActivations,
	}, r.key)
}

func (r *Root) LicenseKey(product string) string {
	mac := hmac.New(sha256.New, r.seed)
	mac.Write([]byte(LicenseKeyPrefix + product))
	return LicenseKeyPrefix + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}
