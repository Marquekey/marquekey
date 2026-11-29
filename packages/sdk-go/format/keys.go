package format

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/json"
	"math/big"
	"slices"
	"strings"
)

var (
	fieldPrime = new(big.Int).Sub(new(big.Int).Lsh(big.NewInt(1), 255), big.NewInt(19))
	groupOrder = mustBigInt("7237005577332262213973186563042994240857116359379907606001950938285454250989")
	torsionY   = []*big.Int{
		big.NewInt(0),
		big.NewInt(1),
		new(big.Int).Sub(fieldPrime, big.NewInt(1)),
		mustBigHex("05fc536d880238b13933c6d305acdfd5f098eff289f4c345b027b2c28f95e826"),
		mustBigHex("7a03ac9277fdc74ec6cc392cfa53202a0f67100d760b3cba4fd84d3d706a17c7"),
	}
)

func mustBigInt(text string) *big.Int {
	value, ok := new(big.Int).SetString(text, 10)
	if !ok {
		panic("format: invalid constant " + text)
	}
	return value
}

func mustBigHex(text string) *big.Int {
	value, ok := new(big.Int).SetString(text, 16)
	if !ok {
		panic("format: invalid constant " + text)
	}
	return value
}

func littleEndian(data []byte) *big.Int {
	reversed := slices.Clone(data)
	slices.Reverse(reversed)
	return new(big.Int).SetBytes(reversed)
}

func isStrictPoint(encoded []byte) bool {
	if len(encoded) != ed25519PublicKeyBytes {
		return false
	}
	y := littleEndian(encoded)
	y.SetBit(y, 255, 0)
	if y.Cmp(fieldPrime) >= 0 {
		return false
	}
	for _, torsion := range torsionY {
		if y.Cmp(torsion) == 0 {
			return false
		}
	}
	return true
}

func verifyEd25519(publicKey, signature, message []byte) bool {
	if len(signature) != ed25519SignatureBytes || !isStrictPoint(publicKey) || !isStrictPoint(signature[:32]) {
		return false
	}
	if littleEndian(signature[32:]).Cmp(groupOrder) >= 0 {
		return false
	}
	return ed25519.Verify(ed25519.PublicKey(publicKey), message, signature)
}

var privateJWKMembers = []string{"priv", "d", "seed"}

type JWK struct {
	Kty string
	Alg string
	Pub string

	private bool
}

func (k JWK) MarshalJSON() ([]byte, error) {
	return json.Marshal(struct {
		Kty string `json:"kty"`
		Alg string `json:"alg"`
		Pub string `json:"pub"`
	}{k.Kty, k.Alg, k.Pub})
}

func (k *JWK) UnmarshalJSON(data []byte) error {
	var members map[string]json.RawMessage
	if err := json.Unmarshal(data, &members); err != nil {
		return err
	}
	*k = JWK{}
	for _, member := range privateJWKMembers {
		if _, found := members[member]; found {
			k.private = true
		}
	}
	text := func(name string) string {
		var value string
		if json.Unmarshal(members[name], &value) != nil {
			return ""
		}
		return value
	}
	k.Kty, k.Alg, k.Pub = text("kty"), text("alg"), text("pub")
	return nil
}

func PublicKeyToJWK(publicKey []byte) (JWK, error) {
	if len(publicKey) != compositePublicKeyBytes {
		return JWK{}, fail(ErrMalformed)
	}
	return JWK{Kty: "AKP", Alg: CompositeAlgorithm, Pub: encodeBase64url(publicKey)}, nil
}

func (k JWK) PublicKey() ([]byte, error) {
	if k.private || k.Kty != "AKP" || k.Alg != CompositeAlgorithm {
		return nil, fail(ErrMalformed)
	}
	return publicKeyBytes(k.Pub)
}

func publicKeyBytes(text string) ([]byte, error) {
	if len(text) != compositePublicKeyLength {
		return nil, fail(ErrMalformed)
	}
	return decodeExact(text, compositePublicKeyBytes)
}

func hasStrictEd25519Half(publicKey []byte) bool {
	return len(publicKey) == compositePublicKeyBytes && isStrictPoint(publicKey[mldsa65PublicKeyBytes:])
}

func jwkFromClaim(value any) (JWK, []byte, error) {
	object, ok := value.(*jsonObject)
	if !ok {
		return JWK{}, nil, fail(ErrMalformed)
	}
	for _, member := range privateJWKMembers {
		if object.has(member) {
			return JWK{}, nil, fail(ErrMalformed)
		}
	}
	kty, _ := object.claim("kty").(string)
	alg, _ := object.claim("alg").(string)
	pub, _ := object.claim("pub").(string)
	jwk := JWK{Kty: kty, Alg: alg, Pub: pub}
	publicKey, err := jwk.PublicKey()
	if err != nil {
		return JWK{}, nil, err
	}
	return jwk, publicKey, nil
}

func Thumbprint(publicKey []byte) (string, error) {
	jwk, err := PublicKeyToJWK(publicKey)
	if err != nil {
		return "", err
	}
	digest := sha256.Sum256([]byte(`{"alg":"` + jwk.Alg + `","kty":"` + jwk.Kty + `","pub":"` + jwk.Pub + `"}`))
	return encodeBase64url(digest[:]), nil
}

func EncodePublicKey(mode Mode, publicKey []byte) (string, error) {
	jwk, err := PublicKeyToJWK(publicKey)
	if err != nil {
		return "", err
	}
	if !isMode(string(mode)) {
		return "", fail(ErrMalformed)
	}
	return publicKeyPrefix + string(mode) + "_" + jwk.Pub, nil
}

type trustedRoot struct {
	kid       string
	mode      Mode
	publicKey []byte
}

func decodePublicKey(text string) (trustedRoot, error) {
	for _, mode := range []Mode{ModeTest, ModeLive, ModeDev} {
		body, found := strings.CutPrefix(text, publicKeyPrefix+string(mode)+"_")
		if !found {
			continue
		}
		data, err := publicKeyBytes(body)
		if err != nil || !hasStrictEd25519Half(data) {
			break
		}
		kid, err := Thumbprint(data)
		if err != nil {
			break
		}
		return trustedRoot{kid: kid, mode: mode, publicKey: data}, nil
	}
	return trustedRoot{}, fail(ErrInvalidConfig)
}

func sha256Base64url(data []byte) string {
	digest := sha256.Sum256(data)
	return encodeBase64url(digest[:])
}
