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

type JWK struct {
	Kty string
	Crv string
	X   string

	private bool
}

func (k JWK) MarshalJSON() ([]byte, error) {
	return json.Marshal(struct {
		Kty string `json:"kty"`
		Crv string `json:"crv"`
		X   string `json:"x"`
	}{k.Kty, k.Crv, k.X})
}

func (k *JWK) UnmarshalJSON(data []byte) error {
	var members map[string]json.RawMessage
	if err := json.Unmarshal(data, &members); err != nil {
		return err
	}
	*k = JWK{}
	_, k.private = members["d"]
	text := func(name string) string {
		var value string
		if json.Unmarshal(members[name], &value) != nil {
			return ""
		}
		return value
	}
	k.Kty, k.Crv, k.X = text("kty"), text("crv"), text("x")
	return nil
}

func PublicKeyToJWK(publicKey ed25519.PublicKey) (JWK, error) {
	if len(publicKey) != ed25519PublicKeyBytes {
		return JWK{}, fail(ErrMalformed)
	}
	return JWK{Kty: "OKP", Crv: "Ed25519", X: encodeBase64url(publicKey)}, nil
}

func (k JWK) PublicKey() (ed25519.PublicKey, error) {
	if k.private || k.Kty != "OKP" || k.Crv != "Ed25519" || !isThumbprint(k.X) {
		return nil, fail(ErrMalformed)
	}
	data, err := decodeBase64url(k.X)
	if err != nil {
		return nil, err
	}
	return ed25519.PublicKey(data), nil
}

func jwkFromClaim(value any) (JWK, ed25519.PublicKey, error) {
	object, ok := value.(*jsonObject)
	if !ok || object.has("d") {
		return JWK{}, nil, fail(ErrMalformed)
	}
	kty, _ := object.claim("kty").(string)
	crv, _ := object.claim("crv").(string)
	x, _ := object.claim("x").(string)
	jwk := JWK{Kty: kty, Crv: crv, X: x}
	publicKey, err := jwk.PublicKey()
	if err != nil {
		return JWK{}, nil, err
	}
	return jwk, publicKey, nil
}

func Thumbprint(publicKey ed25519.PublicKey) (string, error) {
	jwk, err := PublicKeyToJWK(publicKey)
	if err != nil {
		return "", err
	}
	digest := sha256.Sum256([]byte(`{"crv":"Ed25519","kty":"OKP","x":"` + jwk.X + `"}`))
	return encodeBase64url(digest[:]), nil
}

func EncodePublicKey(mode Mode, publicKey ed25519.PublicKey) (string, error) {
	jwk, err := PublicKeyToJWK(publicKey)
	if err != nil {
		return "", err
	}
	if !isMode(string(mode)) {
		return "", fail(ErrMalformed)
	}
	return publicKeyPrefix + string(mode) + "_" + jwk.X, nil
}

type trustedRoot struct {
	kid       string
	mode      Mode
	publicKey ed25519.PublicKey
}

func decodePublicKey(text string) (trustedRoot, error) {
	for _, mode := range []Mode{ModeTest, ModeLive, ModeDev} {
		prefix := publicKeyPrefix + string(mode) + "_"
		body, found := strings.CutPrefix(text, prefix)
		if !found {
			continue
		}
		if !isThumbprint(body) {
			break
		}
		data, err := decodeBase64url(body)
		if err != nil || !isStrictPoint(data) {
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
