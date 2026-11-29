package format

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"math/big"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func testKey(name string) *SeedKey {
	mldsaSeed := sha256.Sum256([]byte("marquekey-go-format-test/" + name + "/mldsa65"))
	ed25519Seed := sha256.Sum256([]byte("marquekey-go-format-test/" + name + "/ed25519"))
	key, err := ParseSeed(encodeBase64url(append(mldsaSeed[:], ed25519Seed[:]...)))
	if err != nil {
		panic(err)
	}
	return key
}

func publicOf(key *SeedKey) []byte {
	return key.PublicKeyBytes()
}

func encodeLittleEndian(value *big.Int) []byte {
	data := value.FillBytes(make([]byte, 32))
	slices.Reverse(data)
	return data
}

func TestEd25519PrecheckRejectsNonCanonicalAndSmallOrder(t *testing.T) {
	for _, y := range torsionY {
		if isStrictPoint(encodeLittleEndian(y)) {
			t.Errorf("torsion y %x accepted", y)
		}
		withSign := encodeLittleEndian(y)
		withSign[31] |= 0x80
		if isStrictPoint(withSign) {
			t.Errorf("torsion y %x with sign bit accepted", y)
		}
	}
	if isStrictPoint(encodeLittleEndian(fieldPrime)) || isStrictPoint(encodeLittleEndian(new(big.Int).Add(fieldPrime, big.NewInt(2)))) {
		t.Error("y >= p accepted")
	}
	seed := sha256.Sum256([]byte("marquekey-go-format-test/signer"))
	key := ed25519.NewKeyFromSeed(seed[:])
	public := key.Public().(ed25519.PublicKey)
	message := []byte("message")
	signature := ed25519.Sign(key, message)
	if !verifyEd25519(public, signature, message) {
		t.Fatal("valid signature rejected")
	}
	s := littleEndian(signature[32:])
	forged := slices.Clone(signature)
	copy(forged[32:], encodeLittleEndian(new(big.Int).Add(s, groupOrder)))
	if verifyEd25519(public, forged, message) {
		t.Error("S + L accepted")
	}
	if verifyEd25519(public, signature[:63], message) {
		t.Error("short signature accepted")
	}
}

func TestThumbprintsAndPublicKeysOfTheVectorKeys(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "format", "vectors", "v1", "keys.json"))
	if err != nil {
		t.Fatal(err)
	}
	var file struct {
		Keys []struct {
			Seed      string `json:"seed"`
			Pub       string `json:"pub"`
			Kid       string `json:"kid"`
			PublicKey string `json:"publicKey"`
		} `json:"keys"`
	}
	if err := json.Unmarshal(data, &file); err != nil || len(file.Keys) == 0 {
		t.Fatalf("keys.json: %v", err)
	}
	for _, entry := range file.Keys {
		seed, _ := hex.DecodeString(entry.Seed)
		key, err := ParseSeed(encodeBase64url(seed))
		if err != nil {
			t.Fatal(err)
		}
		publicKey := publicOf(key)
		jwk, _ := PublicKeyToJWK(publicKey)
		kid, err := Thumbprint(publicKey)
		if err != nil || jwk.Pub != entry.Pub || kid != entry.Kid {
			t.Fatalf("%s: pub %s kid %s %v", entry.Kid, jwk.Pub, kid, err)
		}
		if entry.PublicKey == "" {
			continue
		}
		root, err := decodePublicKey(entry.PublicKey)
		if err != nil || root.kid != entry.Kid {
			t.Fatalf("%s: %v", entry.PublicKey, err)
		}
		encoded, _ := EncodePublicKey(root.mode, publicKey)
		if encoded != entry.PublicKey {
			t.Fatalf("encode %s", encoded)
		}
	}
}

func TestInvalidPublicKeyStrings(t *testing.T) {
	encoded, _ := EncodePublicKey(ModeLive, publicOf(testKey("root")))
	body := encoded[len("mk_pub_live_"):]
	smallOrder := append(publicOf(testKey("root"))[:mldsa65PublicKeyBytes:mldsa65PublicKeyBytes], make([]byte, ed25519PublicKeyBytes)...)
	smallOrder[mldsa65PublicKeyBytes] = 1
	if len(encoded) != 2658 {
		t.Fatalf("mk_pub_live_ is %d characters, want 2658", len(encoded))
	}
	for _, text := range []string{"mk_pub_prod_" + body, "MK_PUB_LIVE_" + body, encoded + "A", encoded[:len(encoded)-1], "mk_pub_live_" + encodeBase64url(smallOrder), "mk_pub_live_AQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"} {
		if _, err := decodePublicKey(text); codeOf(err) != ErrInvalidConfig {
			t.Errorf("%s: %v", text, err)
		}
	}
}

func TestJWKWithPrivateMemberIsMalformed(t *testing.T) {
	pub := encodeBase64url(publicOf(testKey("instance")))
	members := `"kty":"AKP","alg":"mldsa65-ed25519","pub":"` + pub + `"`
	object, err := parseJSONObject([]byte(`{"jwk":{` + members + `}}`))
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := jwkFromClaim(object.claim("jwk")); err != nil {
		t.Fatalf("public JWK: %v", err)
	}
	for _, member := range []string{"priv", "d", "seed"} {
		object, err := parseJSONObject([]byte(`{"jwk":{` + members + `,"` + member + `":"x"}}`))
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := jwkFromClaim(object.claim("jwk")); codeOf(err) != ErrMalformed {
			t.Fatalf("%s: got %v", member, err)
		}
		var jwk JWK
		if err := jwk.UnmarshalJSON([]byte(`{` + members + `,"` + member + `":""}`)); err != nil {
			t.Fatal(err)
		}
		if _, err := jwk.PublicKey(); codeOf(err) != ErrMalformed {
			t.Fatalf("%s: got %v", member, err)
		}
	}
	for _, other := range []string{`"kty":"OKP","crv":"Ed25519","x":"` + pub[len(pub)-43:] + `"`, `"kty":"AKP","alg":"EdDSA","pub":"` + pub + `"`, `"kty":"AKP","alg":"mldsa65-ed25519","pub":"` + pub[1:] + `"`} {
		object, err := parseJSONObject([]byte(`{"jwk":{` + other + `}}`))
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := jwkFromClaim(object.claim("jwk")); codeOf(err) != ErrMalformed {
			t.Fatalf("%s: got %v", other, err)
		}
	}
}

func TestGrammars(t *testing.T) {
	sources := map[string]bool{
		"https://licenses.example.com":        true,
		"https://a-b.example.com:8443/x/y.z~": true,
		"http://localhost:65535":              true,
		"http://[::1]/a":                      true,
		"https://example.com:65536":           false,
		"https://example.com:080":             false,
		"https://example.com/":                false,
		"http://example.com":                  false,
		"https://user@example.com":            false,
		"https://Example.com":                 false,
		"https://example.com/a?b":             false,
		"https://example.com/a%20":            false,
	}
	for text, want := range sources {
		if isSourceURL(text) != want {
			t.Errorf("isSourceURL(%q) != %v", text, want)
		}
	}
	if isLicenseSource("https://example.com/v1/instance") || !isLicenseSource("https://example.com/v1") {
		t.Error("src must not contain /v1/instance/ with its trailing slash")
	}
	paths := map[string]bool{
		"bin/acme":     true,
		"a/../b":       false,
		"./a":          false,
		"a./b":         false,
		"CON":          false,
		"dir/com1.txt": false,
		"lpt10":        true,
		"..\\x":        false,
		"C:":           false,
	}
	for path, want := range paths {
		if isInstallPath(path) != want {
			t.Errorf("isInstallPath(%q) != %v", path, want)
		}
	}
	depths := map[string]int{`{"a":{"b":1}}`: 2, `{"a":{"b":[1,2]}}`: 2, `{"a":{"b":{"c":1}}}`: 3, `{"a":[{}]}`: 1 << 30}
	for text, want := range depths {
		object, _ := parseJSONObject([]byte(text))
		if got := metaDepth(object); got != want {
			t.Errorf("metaDepth(%s) = %d, want %d", text, got, want)
		}
	}
	if termOf("subscription", "P0M", true).Kind != TermFixed || termOf("subscription", "P12M", true).Interval != "P12M" || termOf("other", "", false).Kind != TermFixed {
		t.Error("term interpretation")
	}
}
