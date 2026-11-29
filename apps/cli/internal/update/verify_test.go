package update

import (
	"encoding/json"
	"testing"

	"github.com/sigstore/sigstore-go/pkg/testing/ca"
)

const (
	official = "https://github.com/marquekey/marquekey/.github/workflows/cli-release.yml@refs/tags/cli/v1.2.0"
	manifest = `{"version":"1.2.0","cli":{"releases":[{"version":"1.2.0","minimumServerVersion":"0.1.0","files":{"linux/amd64":{"path":"marquekey_1.2.0_linux_amd64","sha256":"abc"}}}]}}`
)

func verifierFor(t *testing.T) (*Verifier, *ca.VirtualSigstore) {
	t.Helper()
	sigstore, err := ca.NewVirtualSigstore()
	if err != nil {
		t.Fatal(err)
	}
	verifier, err := NewVerifier(sigstore)
	if err != nil {
		t.Fatal(err)
	}
	return verifier, sigstore
}

func TestAcceptsTheFixedIdentity(t *testing.T) {
	verifier, sigstore := verifierFor(t)
	entity, err := sigstore.Sign(official, Issuer, []byte(manifest))
	if err != nil {
		t.Fatal(err)
	}
	tag, err := verifier.CheckEntity(entity, []byte(manifest))
	if err != nil || tag != "1.2.0" {
		t.Fatalf("tag %q err %v", tag, err)
	}
}

func TestRejectsOtherIdentities(t *testing.T) {
	cases := map[string]struct{ identity, issuer string }{
		"another workflow":      {"https://github.com/marquekey/marquekey/.github/workflows/release.yml@refs/tags/cli/v1.2.0", Issuer},
		"another repository":    {"https://github.com/someone/marquekey/.github/workflows/cli-release.yml@refs/tags/cli/v1.2.0", Issuer},
		"the sdk-go tag":        {"https://github.com/marquekey/marquekey/.github/workflows/cli-release.yml@refs/tags/packages/sdk-go/v1.2.0", Issuer},
		"the server tag":        {"https://github.com/marquekey/marquekey/.github/workflows/cli-release.yml@refs/tags/v1.2.0", Issuer},
		"a branch":              {"https://github.com/marquekey/marquekey/.github/workflows/cli-release.yml@refs/heads/main", Issuer},
		"a suffixed repository": {"https://github.com/marquekey/marquekey-fork/.github/workflows/cli-release.yml@refs/tags/cli/v1.2.0", Issuer},
		"another issuer":        {official, "https://accounts.example.test"},
		"a person":              {"someone@example.test", Issuer},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			verifier, sigstore := verifierFor(t)
			entity, err := sigstore.Sign(c.identity, c.issuer, []byte(manifest))
			if err != nil {
				t.Fatal(err)
			}
			if _, err := verifier.CheckEntity(entity, []byte(manifest)); err == nil {
				t.Fatal("the manifest was accepted")
			}
		})
	}
}

func TestRejectsAnotherManifestBody(t *testing.T) {
	verifier, sigstore := verifierFor(t)
	entity, err := sigstore.Sign(official, Issuer, []byte(manifest))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := verifier.CheckEntity(entity, []byte(manifest+" ")); err == nil {
		t.Fatal("a changed manifest was accepted")
	}
}

func TestRejectsASignatureFromAnotherRoot(t *testing.T) {
	verifier, _ := verifierFor(t)
	_, stranger := verifierFor(t)
	entity, err := stranger.Sign(official, Issuer, []byte(manifest))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := verifier.CheckEntity(entity, []byte(manifest)); err == nil {
		t.Fatal("a signature of another root was accepted")
	}
}

func TestRejectsAnInvalidBundle(t *testing.T) {
	verifier, _ := verifierFor(t)
	if _, err := verifier.Check([]byte("{}"), []byte(manifest)); err == nil {
		t.Fatal("an invalid bundle was accepted")
	}
}

func TestOfficialLoadsTheEmbeddedRoot(t *testing.T) {
	if _, err := Official(); err != nil {
		t.Fatal(err)
	}
}

func TestPickFile(t *testing.T) {
	file, err := PickFile([]byte(manifest), "1.2.0", "1.2.0", "linux/amd64")
	if err != nil || file.Path != "marquekey_1.2.0_linux_amd64" {
		t.Fatalf("%+v %v", file, err)
	}
	if _, err := PickFile([]byte(manifest), "1.1.0", "1.2.0", "linux/amd64"); err == nil {
		t.Fatal("a manifest of another release was accepted")
	}
	if _, err := PickFile([]byte(manifest), "1.2.0", "1.3.0", "linux/amd64"); err == nil {
		t.Fatal("an unlisted version was accepted")
	}
	if _, err := PickFile([]byte(manifest), "1.2.0", "1.2.0", "darwin/arm64"); err == nil {
		t.Fatal("an unbuilt platform was accepted")
	}
}

func TestPickFileRejectsUnsafePaths(t *testing.T) {
	for _, path := range []string{"../marquekey", "/etc/marquekey", `a\b`, "c:x", ""} {
		body, _ := json.Marshal(map[string]any{"version": "1.2.0", "cli": map[string]any{"releases": []any{
			map[string]any{"version": "1.2.0", "files": map[string]any{"linux/amd64": map[string]string{"path": path, "sha256": "abc"}}},
		}}})
		if _, err := PickFile(body, "1.2.0", "1.2.0", "linux/amd64"); err == nil {
			t.Fatalf("path %q was accepted", path)
		}
	}
}
