package update

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"path"
	"strings"

	"github.com/marquekey/marquekey/apps/cli/internal/output"

	"github.com/sigstore/sigstore-go/pkg/bundle"
	"github.com/sigstore/sigstore-go/pkg/root"
	"github.com/sigstore/sigstore-go/pkg/verify"
)

const (
	Issuer       = "https://token.actions.githubusercontent.com"
	identityBase = `^https://github\.com/marquekey/marquekey/\.github/workflows/cli-release\.yml@refs/tags/cli/v`
	identityTail = `[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$`
	tagPrefix    = "@refs/tags/cli/v"
)

//go:embed trusted_root.json
var embeddedRoot []byte

type File struct {
	Path   string `json:"path"`
	SHA256 string `json:"sha256"`
}

type Manifest struct {
	Version string `json:"version"`
	CLI     struct {
		Releases []struct {
			Version              string          `json:"version"`
			MinimumServerVersion string          `json:"minimumServerVersion"`
			Files                map[string]File `json:"files"`
		} `json:"releases"`
	} `json:"cli"`
}

type Verifier struct {
	verifier *verify.Verifier
	identity verify.CertificateIdentity
}

func NewVerifier(material root.TrustedMaterial, extra ...verify.VerifierOption) (*Verifier, error) {
	verifier, err := verify.NewVerifier(material,
		append([]verify.VerifierOption{verify.WithTransparencyLog(1), verify.WithObserverTimestamps(1)}, extra...)...,
	)
	if err != nil {
		return nil, err
	}
	identity, err := verify.NewShortCertificateIdentity(Issuer, "", "", identityBase+identityTail)
	if err != nil {
		return nil, err
	}
	return &Verifier{verifier: verifier, identity: identity}, nil
}

func Official() (*Verifier, error) {
	material, err := root.NewTrustedRootFromJSON(embeddedRoot)
	if err != nil {
		return nil, err
	}
	return NewVerifier(material, verify.WithSignedCertificateTimestamps(1))
}

func signatureInvalid(message string) *output.Error {
	return &output.Error{Code: "local_error", Message: message + "; nothing changed"}
}

func (v *Verifier) CheckEntity(entity verify.SignedEntity, body []byte) (string, error) {
	policy := verify.NewPolicy(verify.WithArtifact(strings.NewReader(string(body))), verify.WithCertificateIdentity(v.identity))
	result, err := v.verifier.Verify(entity, policy)
	if err != nil || result.Signature == nil || result.Signature.Certificate == nil {
		return "", signatureInvalid("the release manifest is not signed by the release workflow of Marquekey")
	}
	_, tag, found := strings.Cut(result.Signature.Certificate.SubjectAlternativeName, tagPrefix)
	if !found {
		return "", signatureInvalid("the release manifest is not signed by the release workflow of Marquekey")
	}
	return tag, nil
}

func (v *Verifier) Check(bundleJSON []byte, body []byte) (string, error) {
	signed := &bundle.Bundle{}
	if err := signed.UnmarshalJSON(bundleJSON); err != nil {
		return "", signatureInvalid("the signature of the release manifest is not a valid Sigstore bundle")
	}
	return v.CheckEntity(signed, body)
}

func PickFile(body []byte, signedVersion string, version string, target string) (File, error) {
	var manifest Manifest
	if json.Unmarshal(body, &manifest) != nil || manifest.Version != signedVersion {
		return File{}, signatureInvalid("the release manifest does not belong to the release that signed it")
	}
	for _, entry := range manifest.CLI.Releases {
		if entry.Version != version {
			continue
		}
		file, ok := entry.Files[target]
		if !ok {
			return File{}, &output.Error{Code: "local_error", Message: fmt.Sprintf("the CLI %s is not built for %s", version, target)}
		}
		if file.Path == "" || path.IsAbs(file.Path) || strings.ContainsAny(file.Path, `\:`) || strings.Contains(file.Path, "..") {
			return File{}, signatureInvalid("the release manifest has an unsafe path " + file.Path)
		}
		return file, nil
	}
	return File{}, signatureInvalid("the release manifest does not list the CLI " + version)
}
