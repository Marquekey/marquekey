package interop

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"marquekey.com/go/format"
)

var sharedVectorsDir = filepath.Join("..", "..", "..", "format", "vectors", "v1")

type compositeVector struct {
	ID        string `json:"id"`
	Signer    string `json:"signer,omitempty"`
	PublicKey string `json:"publicKey"`
	Domain    string `json:"domain"`
	Message   string `json:"message"`
	Signature string `json:"signature"`
	Expected  string `json:"expected,omitempty"`
}

type signEntry struct {
	ID      string `json:"id"`
	Domain  string `json:"domain"`
	Message string `json:"message"`
}

var compositeDomains = []format.Domain{format.DomainJWS, format.DomainInstanceRequest, format.DomainRelayBatch, format.DomainRootFile, format.DomainKeyProof}

func domainMessage(domain format.Domain) []byte {
	if domain == format.DomainKeyProof {
		digest := sha256.Sum256([]byte("marquekey-go-interop/composite/key-proof"))
		return digest[:]
	}
	return []byte("interop message for " + string(domain))
}

func runComposite(t *testing.T, command string, input any, output any) {
	t.Helper()
	bun, err := exec.LookPath("bun")
	if err != nil {
		if os.Getenv("CI") != "" {
			t.Fatal("bun is not installed; the composite interop test runs WebCrypto")
		}
		t.Skip("bun is not installed; the composite interop test runs WebCrypto")
	}
	payload, err := json.Marshal(input)
	check(t, err)
	cmd := exec.Command(bun, filepath.Join("testdata", "composite", "composite.ts"), command)
	cmd.Stdin = bytes.NewReader(payload)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("composite.ts %s: %v\n%s", command, err, stderr.String())
	}
	check(t, json.Unmarshal(out, output))
}

func signEntries(prefix string) []signEntry {
	entries := make([]signEntry, 0, len(compositeDomains))
	for _, domain := range compositeDomains {
		entries = append(entries, signEntry{ID: prefix + "-" + string(domain), Domain: string(domain), Message: encoding.EncodeToString(domainMessage(domain))})
	}
	return entries
}

func goSign(t *testing.T, seed string, prefix string) []compositeVector {
	t.Helper()
	key, err := format.ParseSeed(seed)
	check(t, err)
	vectors := []compositeVector{}
	for _, entry := range signEntries(prefix) {
		signature, err := format.Sign(key, format.Domain(entry.Domain), domainMessage(format.Domain(entry.Domain)))
		check(t, err)
		vectors = append(vectors, compositeVector{ID: entry.ID, Signer: "go", PublicKey: key.PublicKey(), Domain: entry.Domain, Message: entry.Message, Signature: signature, Expected: "valid"})
	}
	return vectors
}

func goVerify(vector compositeVector) string {
	message, err := encoding.DecodeString(vector.Message)
	if err != nil {
		return string(format.ErrMalformed)
	}
	err = format.Verify(vector.PublicKey, format.Domain(vector.Domain), message, vector.Signature)
	var formatErr *format.Error
	switch {
	case err == nil:
		return "valid"
	case errors.As(err, &formatErr):
		return string(formatErr.Code)
	default:
		return err.Error()
	}
}

func tsVerify(t *testing.T, vectors []compositeVector) map[string]string {
	t.Helper()
	var verified struct{ Results map[string]string }
	runComposite(t, "verify", map[string]any{"vectors": vectors}, &verified)
	return verified.Results
}

func TestCompositeGoSignsAndWebCryptoVerifiesInEveryDomain(t *testing.T) {
	seed, _, err := format.GenerateSigningKey()
	check(t, err)
	vectors := goSign(t, seed, "go")
	results := tsVerify(t, vectors)
	for _, vector := range vectors {
		if results[vector.ID] != "valid" {
			t.Errorf("%s: WebCrypto says %q", vector.ID, results[vector.ID])
		}
	}
	if len(results) != len(compositeDomains) {
		t.Fatalf("WebCrypto verified %d vectors, want %d", len(results), len(compositeDomains))
	}
}

func TestCompositeWebCryptoSignsAndGoVerifiesInEveryDomain(t *testing.T) {
	var signed struct{ Vectors []compositeVector }
	runComposite(t, "sign", map[string]any{"entries": signEntries("ts")}, &signed)
	if len(signed.Vectors) != len(compositeDomains) {
		t.Fatalf("WebCrypto signed %d vectors, want %d", len(signed.Vectors), len(compositeDomains))
	}
	for _, vector := range signed.Vectors {
		if got := goVerify(vector); got != "valid" {
			t.Errorf("%s: Go says %q", vector.ID, got)
		}
	}
}

type sharedVector struct {
	ID    string `json:"id"`
	Kind  string `json:"kind"`
	Input struct {
		Alg string `json:"alg"`
		JWK struct {
			Kty  string  `json:"kty"`
			Pub  string  `json:"pub"`
			Priv *string `json:"priv"`
		} `json:"jwk"`
		Domain    string `json:"domain"`
		Message   string `json:"message"`
		Signature string `json:"signature"`
	} `json:"input"`
	Expected struct {
		Result string `json:"result"`
		Code   string `json:"code"`
	} `json:"expected"`
}

func sharedCompositeVectors(t *testing.T) []compositeVector {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(sharedVectorsDir, "index.json"))
	check(t, err)
	var index struct {
		Vectors []struct {
			Kind string `json:"kind"`
			File string `json:"file"`
		} `json:"vectors"`
	}
	check(t, json.Unmarshal(data, &index))
	vectors := []compositeVector{}
	for _, entry := range index.Vectors {
		if entry.Kind != "composite" {
			continue
		}
		data, err := os.ReadFile(filepath.Join(sharedVectorsDir, entry.File))
		check(t, err)
		var shared sharedVector
		check(t, json.Unmarshal(data, &shared))
		jwk := shared.Input.JWK
		if shared.Input.Alg != format.CompositeAlgorithm || jwk.Kty != "AKP" || jwk.Priv != nil {
			continue
		}
		expected := shared.Expected.Result
		if expected == "error" {
			expected = shared.Expected.Code
		}
		vectors = append(vectors, compositeVector{ID: shared.ID, PublicKey: jwk.Pub, Domain: shared.Input.Domain, Message: shared.Input.Message, Signature: shared.Input.Signature, Expected: expected})
	}
	return vectors
}

func TestTheSharedCompositeVectorsAgreeInGoAndWebCrypto(t *testing.T) {
	vectors := sharedCompositeVectors(t)
	valid := map[string]bool{}
	for _, vector := range vectors {
		if vector.Expected == "valid" {
			valid[vector.Domain] = true
		}
		if got := goVerify(vector); got != vector.Expected {
			t.Errorf("%s: Go says %q, want %q", vector.ID, got, vector.Expected)
		}
	}
	if len(valid) != len(compositeDomains) {
		t.Fatalf("valid shared vectors in %d domains, want %d", len(valid), len(compositeDomains))
	}
	results := tsVerify(t, vectors)
	for _, vector := range vectors {
		if results[vector.ID] != vector.Expected {
			t.Errorf("%s: WebCrypto says %q, want %q", vector.ID, results[vector.ID], vector.Expected)
		}
	}
}
