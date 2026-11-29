package format

import (
	"crypto/ed25519"
	"crypto/mldsa"
	"crypto/rand"
	"sync"
)

const CompositeAlgorithm = "mldsa65-ed25519"

type Domain string

const (
	DomainJWS             Domain = "jws:v1"
	DomainInstanceRequest Domain = "instance-request:v1"
	DomainRelayBatch      Domain = "relay-batch:v1"
	DomainRootFile        Domain = "root-file:v1"
	DomainKeyProof        Domain = "key-proof:v1"
)

var domains = []Domain{DomainJWS, DomainInstanceRequest, DomainRelayBatch, DomainRootFile, DomainKeyProof}

const (
	mldsa65PublicKeyBytes    = 1952
	mldsa65SignatureBytes    = 3309
	compositeHalfSeedBytes   = 32
	compositeSeedBytes       = 2 * compositeHalfSeedBytes
	compositePublicKeyBytes  = mldsa65PublicKeyBytes + ed25519PublicKeyBytes
	compositeSignatureBytes  = mldsa65SignatureBytes + ed25519SignatureBytes
	compositePublicKeyLength = (compositePublicKeyBytes*4 + 2) / 3
	compositeSignatureLength = (compositeSignatureBytes*4 + 2) / 3
	SeedLength               = (compositeSeedBytes*4 + 2) / 3
)

const (
	CauseRuntimeWithoutMLDSA    Cause = "runtime_without_mldsa"
	RuntimeWithoutMLDSANextStep       = "Use Node 24.7 or newer, Bun, Deno, Go 1.27 without GOFIPS140=v1.0.0, or Python with a cryptography release that has ML-DSA"
)

type SignatureParts struct {
	MLDSA   []byte
	Ed25519 []byte
}

type SigningKey interface {
	SignParts(message []byte) (SignatureParts, error)
}

type SignerFunc func(message []byte) (SignatureParts, error)

func (f SignerFunc) SignParts(message []byte) (SignatureParts, error) {
	return f(message)
}

type SeedKey struct {
	mldsa   *mldsa.PrivateKey
	ed25519 ed25519.PrivateKey
}

var mldsaAvailable = sync.OnceValue(func() bool {
	_, err := mldsa.NewPublicKey(mldsa.MLDSA65(), make([]byte, mldsa65PublicKeyBytes))
	return err == nil
})

var (
	verifyMLDSAPart   = verifyMLDSA65
	verifyEd25519Part = verifyEd25519
)

func CheckRuntime() error {
	if !mldsaAvailable() {
		return &Error{Code: ErrInvalidConfig, Cause: CauseRuntimeWithoutMLDSA}
	}
	return nil
}

func isDomain(domain Domain) bool {
	for _, known := range domains {
		if domain == known {
			return true
		}
	}
	return false
}

func compositeMessage(domain Domain, message []byte) []byte {
	prefix := CompositeAlgorithm + "\n" + string(domain) + "\n"
	signed := make([]byte, 0, len(prefix)+len(message))
	return append(append(signed, prefix...), message...)
}

func decodeExact(text string, length int) ([]byte, error) {
	data, err := decodeBase64url(text)
	if err != nil || len(data) != length {
		return nil, fail(ErrMalformed)
	}
	return data, nil
}

func ParseSeed(seed string) (*SeedKey, error) {
	if err := CheckRuntime(); err != nil {
		return nil, err
	}
	raw, err := decodeExact(seed, compositeSeedBytes)
	if err != nil {
		return nil, fail(ErrInvalidConfig)
	}
	key, err := mldsa.NewPrivateKey(mldsa.MLDSA65(), raw[:compositeHalfSeedBytes])
	if err != nil {
		return nil, fail(ErrInvalidConfig)
	}
	return &SeedKey{mldsa: key, ed25519: ed25519.NewKeyFromSeed(raw[compositeHalfSeedBytes:])}, nil
}

func (k *SeedKey) PublicKey() string {
	return encodeBase64url(k.PublicKeyBytes())
}

func (k *SeedKey) PublicKeyBytes() []byte {
	return append(k.mldsa.PublicKey().Bytes(), k.ed25519.Public().(ed25519.PublicKey)...)
}

func (k *SeedKey) SignParts(message []byte) (SignatureParts, error) {
	if k == nil {
		return SignatureParts{}, fail(ErrInvalidConfig)
	}
	signature, err := k.mldsa.Sign(rand.Reader, message, &mldsa.Options{})
	if err != nil {
		return SignatureParts{}, err
	}
	return SignatureParts{MLDSA: signature, Ed25519: ed25519.Sign(k.ed25519, message)}, nil
}

func GenerateSigningKey() (seed string, publicKey string, err error) {
	if err := CheckRuntime(); err != nil {
		return "", "", err
	}
	raw := make([]byte, compositeSeedBytes)
	if _, err := rand.Read(raw); err != nil {
		return "", "", err
	}
	seed = encodeBase64url(raw)
	publicKey, err = PublicKeyOf(seed)
	if err != nil {
		return "", "", err
	}
	return seed, publicKey, nil
}

func PublicKeyOf(seed string) (string, error) {
	key, err := ParseSeed(seed)
	if err != nil {
		return "", err
	}
	return key.PublicKey(), nil
}

func Sign(signer SigningKey, domain Domain, message []byte) (string, error) {
	if err := CheckRuntime(); err != nil {
		return "", err
	}
	if signer == nil || !isDomain(domain) {
		return "", fail(ErrInvalidConfig)
	}
	parts, err := signer.SignParts(compositeMessage(domain, message))
	if err != nil {
		return "", err
	}
	if len(parts.MLDSA) != mldsa65SignatureBytes || len(parts.Ed25519) != ed25519SignatureBytes {
		return "", fail(ErrInvalidConfig)
	}
	signature := make([]byte, 0, compositeSignatureBytes)
	signature = append(append(signature, parts.MLDSA...), parts.Ed25519...)
	return encodeBase64url(signature), nil
}

func Verify(publicKey string, domain Domain, message []byte, signature string) error {
	if err := CheckRuntime(); err != nil {
		return err
	}
	if !isDomain(domain) {
		return fail(ErrInvalidConfig)
	}
	rawKey, err := decodeExact(publicKey, compositePublicKeyBytes)
	if err != nil {
		return err
	}
	rawSignature, err := decodeExact(signature, compositeSignatureBytes)
	if err != nil {
		return err
	}
	return verifyComposite(rawKey, domain, message, rawSignature)
}

func verifyComposite(rawKey []byte, domain Domain, message []byte, rawSignature []byte) error {
	if err := CheckRuntime(); err != nil {
		return err
	}
	if !isDomain(domain) {
		return fail(ErrInvalidConfig)
	}
	if len(rawKey) != compositePublicKeyBytes || len(rawSignature) != compositeSignatureBytes {
		return fail(ErrMalformed)
	}
	signed := compositeMessage(domain, message)
	isMLDSAValid := verifyMLDSAPart(rawKey[:mldsa65PublicKeyBytes], rawSignature[:mldsa65SignatureBytes], signed)
	isEd25519Valid := verifyEd25519Part(rawKey[mldsa65PublicKeyBytes:], rawSignature[mldsa65SignatureBytes:], signed)
	if !isMLDSAValid || !isEd25519Valid {
		return fail(ErrBadSignature)
	}
	return nil
}

func verifyMLDSA65(publicKey, signature, message []byte) bool {
	key, err := mldsa.NewPublicKey(mldsa.MLDSA65(), publicKey)
	if err != nil {
		return false
	}
	return mldsa.Verify(key, message, signature, &mldsa.Options{}) == nil
}
