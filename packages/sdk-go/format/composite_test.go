package format

import (
	"bytes"
	"crypto/ed25519"
	"crypto/fips140"
	"crypto/mldsa"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
)

const fips140V1Env = "MARQUEKEY_TEST_FIPS140_V1"

func compositeTestSeed(name string) string {
	mldsaSeed := sha256.Sum256([]byte("marquekey-composite-test/mldsa/" + name))
	ed25519Seed := sha256.Sum256([]byte("marquekey-composite-test/ed25519/" + name))
	return encodeBase64url(append(mldsaSeed[:], ed25519Seed[:]...))
}

func compositeTestKey(t *testing.T, name string) (*SeedKey, string) {
	t.Helper()
	key, err := ParseSeed(compositeTestSeed(name))
	if err != nil {
		t.Fatal(err)
	}
	return key, key.PublicKey()
}

func mustSignComposite(t *testing.T, signer SigningKey, domain Domain, message []byte) string {
	t.Helper()
	signature, err := Sign(signer, domain, message)
	if err != nil {
		t.Fatal(err)
	}
	return signature
}

func mustDecodeBase64url(t *testing.T, text string) []byte {
	t.Helper()
	data, err := decodeBase64url(text)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func expectCompositeCode(t *testing.T, err error, code ErrorCode) {
	t.Helper()
	var formatErr *Error
	if !errors.As(err, &formatErr) || formatErr.Code != code {
		t.Fatalf("got %v, want %s", err, code)
	}
}

func TestCompositeSignsAndVerifiesInEveryDomain(t *testing.T) {
	key, publicKey := compositeTestKey(t, "every-domain")
	message := []byte("payload.signing-input")
	for _, domain := range domains {
		t.Run(string(domain), func(t *testing.T) {
			signature := mustSignComposite(t, key, domain, message)
			if err := Verify(publicKey, domain, message, signature); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestCompositeSizesMatchTheLayout(t *testing.T) {
	seed, publicKey, err := GenerateSigningKey()
	if err != nil {
		t.Fatal(err)
	}
	key, err := ParseSeed(seed)
	if err != nil {
		t.Fatal(err)
	}
	signature := mustSignComposite(t, key, DomainJWS, []byte("m"))
	for name, got := range map[string][2]int{
		"seed":      {len(seed), 86},
		"publicKey": {len(publicKey), 2646},
		"signature": {len(signature), 4498},
	} {
		if got[0] != got[1] {
			t.Errorf("%s has %d characters, want %d", name, got[0], got[1])
		}
	}
	derived, err := PublicKeyOf(seed)
	if err != nil || derived != publicKey {
		t.Fatalf("PublicKeyOf = %q, %v", derived, err)
	}
}

func TestCompositeLayoutIsMLDSAThenEd25519OverThePrefixedMessageWithEmptyContext(t *testing.T) {
	seed := compositeTestSeed("layout")
	raw := mustDecodeBase64url(t, seed)
	key, publicKey := compositeTestKey(t, "layout")
	rawKey := mustDecodeBase64url(t, publicKey)
	mldsaKey, err := mldsa.NewPrivateKey(mldsa.MLDSA65(), raw[:32])
	if err != nil {
		t.Fatal(err)
	}
	ed25519Key := ed25519.NewKeyFromSeed(raw[32:])
	if !bytes.Equal(rawKey[:1952], mldsaKey.PublicKey().Bytes()) || !bytes.Equal(rawKey[1952:], ed25519Key.Public().(ed25519.PublicKey)) {
		t.Fatal("public key is not pk_mldsa65 || pk_ed25519")
	}
	message := []byte("hello")
	signature := mustDecodeBase64url(t, mustSignComposite(t, key, DomainRelayBatch, message))
	signed := []byte("mldsa65-ed25519\nrelay-batch:v1\nhello")
	if err := mldsa.Verify(mldsaKey.PublicKey(), signed, signature[:3309], nil); err != nil {
		t.Fatalf("ML-DSA half with empty context: %v", err)
	}
	if !ed25519.Verify(ed25519Key.Public().(ed25519.PublicKey), signed, signature[3309:]) {
		t.Fatal("Ed25519 half does not verify the prefixed message")
	}
}

func TestCompositeRejectsAnyHalfOrDomainMismatch(t *testing.T) {
	key, publicKey := compositeTestKey(t, "halves")
	other, _ := compositeTestKey(t, "other")
	message := []byte("message")
	good := mustDecodeBase64url(t, mustSignComposite(t, key, DomainJWS, message))
	foreign := mustDecodeBase64url(t, mustSignComposite(t, other, DomainJWS, message))
	otherMessage := mustDecodeBase64url(t, mustSignComposite(t, key, DomainJWS, []byte("other message")))
	combine := func(mldsaHalf, ed25519Half []byte) string {
		return encodeBase64url(append(append([]byte{}, mldsaHalf[:3309]...), ed25519Half[3309:]...))
	}
	cases := map[string]string{
		"only the ML-DSA half is valid":       combine(good, foreign),
		"only the Ed25519 half is valid":      combine(foreign, good),
		"halves swapped between two messages": combine(otherMessage, good),
	}
	for name, signature := range cases {
		t.Run(name, func(t *testing.T) {
			expectCompositeCode(t, Verify(publicKey, DomainJWS, message, signature), ErrBadSignature)
		})
	}
	t.Run("another domain", func(t *testing.T) {
		expectCompositeCode(t, Verify(publicKey, DomainInstanceRequest, message, encodeBase64url(good)), ErrBadSignature)
	})
	t.Run("ML-DSA context equal to the domain", func(t *testing.T) {
		raw := mustDecodeBase64url(t, compositeTestSeed("halves"))
		mldsaKey, err := mldsa.NewPrivateKey(mldsa.MLDSA65(), raw[:32])
		if err != nil {
			t.Fatal(err)
		}
		signed := compositeMessage(DomainJWS, message)
		withContext, err := mldsaKey.Sign(rand.Reader, signed, &mldsa.Options{Context: string(DomainJWS)})
		if err != nil {
			t.Fatal(err)
		}
		signature := append(withContext, good[3309:]...)
		expectCompositeCode(t, Verify(publicKey, DomainJWS, message, encodeBase64url(signature)), ErrBadSignature)
	})
}

func TestCompositeRejectsWrongSizesAndUnknownDomains(t *testing.T) {
	key, publicKey := compositeTestKey(t, "sizes")
	message := []byte("m")
	signature := mustDecodeBase64url(t, mustSignComposite(t, key, DomainJWS, message))
	rawKey := mustDecodeBase64url(t, publicKey)
	cases := map[string]error{
		"signature of 3372 bytes":  Verify(publicKey, DomainJWS, message, encodeBase64url(signature[:3372])),
		"signature of 3374 bytes":  Verify(publicKey, DomainJWS, message, encodeBase64url(append(signature, 0))),
		"public key of 1983 bytes": Verify(encodeBase64url(rawKey[:1983]), DomainJWS, message, encodeBase64url(signature)),
		"padded signature":         Verify(publicKey, DomainJWS, message, encodeBase64url(signature)+"="),
	}
	for name, err := range cases {
		t.Run(name, func(t *testing.T) { expectCompositeCode(t, err, ErrMalformed) })
	}
	expectCompositeCode(t, Verify(publicKey, Domain("jws:v2"), message, encodeBase64url(signature)), ErrInvalidConfig)
	_, err := Sign(key, Domain("other:v1"), message)
	expectCompositeCode(t, err, ErrInvalidConfig)
	_, err = ParseSeed(encodeBase64url(make([]byte, 63)))
	expectCompositeCode(t, err, ErrInvalidConfig)
}

func TestCompositeAppliesTheStrictEd25519Precheck(t *testing.T) {
	key, publicKey := compositeTestKey(t, "strict")
	message := []byte("m")
	signature := mustDecodeBase64url(t, mustSignComposite(t, key, DomainJWS, message))
	rawKey := mustDecodeBase64url(t, publicKey)
	smallOrder := append(append([]byte{}, rawKey[:1952]...), make([]byte, 32)...)
	smallOrder[1952] = 1
	expectCompositeCode(t, Verify(encodeBase64url(smallOrder), DomainJWS, message, encodeBase64url(signature)), ErrBadSignature)
	nonCanonical := append([]byte{}, signature...)
	s := littleEndian(nonCanonical[3309+32:])
	s.Add(s, groupOrder)
	encoded := s.FillBytes(make([]byte, 32))
	for i := range 32 {
		nonCanonical[3309+32+i] = encoded[31-i]
	}
	expectCompositeCode(t, Verify(publicKey, DomainJWS, message, encodeBase64url(nonCanonical)), ErrBadSignature)
}

func TestCompositeVerifiesTheSecondHalfWhenTheFirstFails(t *testing.T) {
	key, publicKey := compositeTestKey(t, "both")
	signature := mustSignComposite(t, key, DomainJWS, []byte("m"))
	var mldsaCalls, ed25519Calls int
	originalMLDSA, originalEd25519 := verifyMLDSAPart, verifyEd25519Part
	t.Cleanup(func() { verifyMLDSAPart, verifyEd25519Part = originalMLDSA, originalEd25519 })
	verifyMLDSAPart = func(publicKey, signature, message []byte) bool {
		mldsaCalls++
		return false
	}
	verifyEd25519Part = func(publicKey, signature, message []byte) bool {
		ed25519Calls++
		return originalEd25519(publicKey, signature, message)
	}
	expectCompositeCode(t, Verify(publicKey, DomainJWS, []byte("m"), signature), ErrBadSignature)
	if mldsaCalls != 1 || ed25519Calls != 1 {
		t.Fatalf("ML-DSA called %d times and Ed25519 %d times, want 1 and 1", mldsaCalls, ed25519Calls)
	}
}

func TestCompositeSignsWithAnExternalSigner(t *testing.T) {
	key, publicKey := compositeTestKey(t, "external")
	var seen []byte
	external := SignerFunc(func(message []byte) (SignatureParts, error) {
		seen = message
		return key.SignParts(message)
	})
	signature := mustSignComposite(t, external, DomainKeyProof, []byte("challenge"))
	if string(seen) != "mldsa65-ed25519\nkey-proof:v1\nchallenge" {
		t.Fatalf("external signer saw %q", seen)
	}
	if err := Verify(publicKey, DomainKeyProof, []byte("challenge"), signature); err != nil {
		t.Fatal(err)
	}
	short := SignerFunc(func(message []byte) (SignatureParts, error) {
		parts, err := key.SignParts(message)
		parts.Ed25519 = parts.Ed25519[:63]
		return parts, err
	})
	_, err := Sign(short, DomainKeyProof, []byte("challenge"))
	expectCompositeCode(t, err, ErrInvalidConfig)
	failing := errors.New("kms unavailable")
	_, err = Sign(SignerFunc(func([]byte) (SignatureParts, error) { return SignatureParts{}, failing }), DomainKeyProof, nil)
	if !errors.Is(err, failing) {
		t.Fatalf("got %v, want the signer error", err)
	}
}

func TestCompositeRuntimeWithoutMLDSAIsInvalidConfig(t *testing.T) {
	if testing.Short() {
		t.Skip("builds the package again with GOFIPS140=v1.0.0")
	}
	goBinary := filepath.Join(runtime.GOROOT(), "bin", "go")
	if _, err := os.Stat(goBinary); err != nil {
		goBinary = "go"
	}
	command := exec.Command(goBinary, "test", "-count=1", "-run", "^TestCompositeUnderFIPS140V1$", ".")
	command.Env = append(os.Environ(), "GOFIPS140=v1.0.0", fips140V1Env+"=1")
	output, err := command.CombinedOutput()
	if err != nil {
		t.Fatalf("GOFIPS140=v1.0.0 run failed: %v\n%s", err, output)
	}
}

func TestCompositeUnderFIPS140V1(t *testing.T) {
	if os.Getenv(fips140V1Env) == "" {
		t.Skip("runs only from TestCompositeRuntimeWithoutMLDSAIsInvalidConfig")
	}
	if fips140.Version() != "v1.0.0" {
		t.Fatalf("FIPS 140-3 module is %q, want v1.0.0", fips140.Version())
	}
	assertRuntime := func(name string, err error) {
		t.Helper()
		var formatErr *Error
		if !errors.As(err, &formatErr) || formatErr.Code != ErrInvalidConfig || formatErr.Cause != CauseRuntimeWithoutMLDSA {
			t.Errorf("%s: got %v, want invalid_config with runtime_without_mldsa", name, err)
		}
	}
	assertRuntime("CheckRuntime", CheckRuntime())
	_, _, err := GenerateSigningKey()
	assertRuntime("GenerateSigningKey", err)
	_, err = PublicKeyOf(compositeTestSeed("fips"))
	assertRuntime("PublicKeyOf", err)
	_, err = ParseSeed(compositeTestSeed("fips"))
	assertRuntime("ParseSeed", err)
	_, err = Sign(SignerFunc(func([]byte) (SignatureParts, error) { return SignatureParts{}, nil }), DomainJWS, nil)
	assertRuntime("Sign", err)
	assertRuntime("Verify", Verify("", DomainJWS, nil, ""))
}
