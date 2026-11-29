package interop

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"marquekey.com/go/format"
)

const (
	product  = "prod_interop"
	now      = int64(1792310400)
	issuerID = "iss_01JB7Q2M4X8Z3D5F6G7H8J9K0M"
	release  = "art_01JC0A2B3C4D5E6F7G8H9J0K1M"
)

var encoding = base64.RawURLEncoding

func key(t *testing.T, name string) *format.SeedKey {
	t.Helper()
	mldsaSeed := sha256.Sum256([]byte("marquekey-go-interop/" + name + "/mldsa65"))
	ed25519Seed := sha256.Sum256([]byte("marquekey-go-interop/" + name + "/ed25519"))
	seed, err := format.ParseSeed(encoding.EncodeToString(append(mldsaSeed[:], ed25519Seed[:]...)))
	check(t, err)
	return seed
}

func public(t *testing.T, signer *format.SeedKey) []byte {
	t.Helper()
	raw, err := encoding.DecodeString(signer.PublicKey())
	check(t, err)
	return raw
}

type chain struct {
	root        string
	rootKid     string
	certificate string
	issuer      *format.SeedKey
}

func newChain(t *testing.T, rootKey, issuerKey *format.SeedKey, capability string) chain {
	t.Helper()
	root, err := format.EncodePublicKey(format.ModeLive, public(t, rootKey))
	check(t, err)
	rootKid, err := format.Thumbprint(public(t, rootKey))
	check(t, err)
	jwk, err := format.PublicKeyToJWK(public(t, issuerKey))
	check(t, err)
	certificate, err := format.SignCertificate(format.CertificateClaims{
		Iss: rootKid, Sub: issuerID, Aud: product, Mod: format.ModeLive, Cnf: format.CertificateCnf{JWK: jwk},
		Iat: now - 86400, Nbf: now - 86400, Exp: now + 400*86400, Grace: 30 * 86400,
		Cap: []string{capability}, Features: []string{"sso"}, Limits: map[string]int64{"seats": 100},
		Mdl: 400 * 86400, Mac: 10,
	}, rootKey)
	check(t, err)
	return chain{root: root, rootKid: rootKid, certificate: certificate, issuer: issuerKey}
}

func licenseClaims(t *testing.T) format.LicenseClaims {
	t.Helper()
	jkt, err := format.Thumbprint(public(t, key(t, "instance")))
	check(t, err)
	return format.LicenseClaims{
		Iss: issuerID, Aud: product, Sub: "lic_01JB7R1N8C", Jti: "doc_01JB7S3T5V", Mod: format.ModeLive,
		Cnf: format.LicenseCnf{Jkt: jkt}, Iat: now, Nbf: now - 300, Exp: now + 30*86400, Grace: 7 * 86400,
		Plan: "plan_1", Cus: "cus_1", Features: []string{"sso"}, Limits: map[string]int64{"seats": 5},
		Src: "https://licenses.example.com",
	}
}

func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func libraryVerifies(token string, publicKey []byte) bool {
	_, err := jwt.Parse(
		token,
		func(*jwt.Token) (any, error) { return publicKey, nil },
		jwt.WithTimeFunc(func() time.Time { return time.Unix(now, 0) }),
	)
	return err == nil
}

func decode(t *testing.T, token string) *jwt.Token {
	t.Helper()
	parser := jwt.NewParser()
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		t.Fatalf("token with %d segments", len(parts))
	}
	decoded := &jwt.Token{Raw: token}
	header, err := parser.DecodeSegment(parts[0])
	check(t, err)
	check(t, json.Unmarshal(header, &decoded.Header))
	payload, err := parser.DecodeSegment(parts[1])
	check(t, err)
	claims := jwt.MapClaims{}
	check(t, json.Unmarshal(payload, &claims))
	decoded.Claims = claims
	return decoded
}

func TestTheLibraryDecodesEveryDocumentWeSignAndNeverVerifiesOne(t *testing.T) {
	rootKey := key(t, "root")
	issued := newChain(t, rootKey, key(t, "issuer"), format.CapabilityLicenseIssue)
	license, err := format.SignLicense(licenseClaims(t), issued.issuer)
	check(t, err)
	bundle, err := format.FormatBundle(format.BundleParts{LeafTyp: format.TypLicense, Certificate: issued.certificate, Leaf: license})
	check(t, err)
	verification, err := format.VerifyBundle(bundle, format.BundleOptions{Product: product, Roots: []string{issued.root}, Now: now})
	if err != nil || verification.Status != format.StatusValid {
		t.Fatalf("our verifier: %+v %v", verification, err)
	}
	signer := newChain(t, rootKey, key(t, "signer"), format.CapabilityArtifactSign)
	manifest, err := format.SignArtifactManifest(format.ArtifactManifestClaims{
		Iss: issuerID, Aud: product, Mod: format.ModeLive, Sub: release, Name: "cli", Iat: now, Exp: now + 86400,
		Version: "1.0.0", Channel: "stable", Pub: now - 60, Files: []format.ArtifactFile{{Path: "bin/app", Size: 1, SHA256: strings.Repeat("a", 64)}},
	}, signer.issuer)
	check(t, err)
	revocation, err := format.SignRevocation(format.RevocationClaims{Iss: issued.rootKid, Aud: product, Mod: format.ModeLive, Iat: now, Seq: 1}, rootKey)
	check(t, err)
	activation, err := format.CreateActivationRequest(format.CreateActivationRequestInput{
		CreateRequestInput: format.CreateRequestInput{Key: key(t, "instance"), Product: product, Now: now},
		Mode:               format.ModeLive, Credential: format.LicenseCredential{ActivationCode: "ABCD-EFGH"}, Epoch: 1,
	})
	check(t, err)
	documents := []struct {
		name  string
		token string
		key   []byte
	}{
		{"certificate", issued.certificate, public(t, rootKey)},
		{"license", license, public(t, issued.issuer)},
		{"manifest", manifest, public(t, signer.issuer)},
		{"revocation", revocation, public(t, rootKey)},
		{"request", activation.Token, public(t, key(t, "instance"))},
	}
	for _, document := range documents {
		decoded := decode(t, document.token)
		if decoded.Header["alg"] != format.CompositeAlgorithm {
			t.Errorf("%s: alg %v", document.name, decoded.Header["alg"])
		}
		if _, isText := decoded.Claims.(jwt.MapClaims)["aud"].(string); !isText {
			t.Errorf("%s: aud is not a string", document.name)
		}
		if libraryVerifies(document.token, document.key) {
			t.Errorf("%s: the library verifies a composite signature", document.name)
		}
	}
}

func TestTheLibraryReadsTheRegisteredClaimsOfALicense(t *testing.T) {
	issued := newChain(t, key(t, "root"), key(t, "issuer"), format.CapabilityLicenseIssue)
	claims := licenseClaims(t)
	license, err := format.SignLicense(claims, issued.issuer)
	check(t, err)
	token := decode(t, license)
	iat, err := token.Claims.GetIssuedAt()
	check(t, err)
	nbf, err := token.Claims.GetNotBefore()
	check(t, err)
	exp, err := token.Claims.GetExpirationTime()
	check(t, err)
	aud, err := token.Claims.GetAudience()
	check(t, err)
	iss, err := token.Claims.GetIssuer()
	check(t, err)
	sub, err := token.Claims.GetSubject()
	check(t, err)
	if iat.Unix() != claims.Iat || nbf.Unix() != claims.Nbf || exp.Unix() != claims.Exp {
		t.Fatalf("dates %v %v %v", iat, nbf, exp)
	}
	if len(aud) != 1 || aud[0] != product || iss != issuerID || sub != claims.Sub {
		t.Fatalf("aud %v iss %q sub %q", aud, iss, sub)
	}
	header := token.Header
	if len(header) != 3 || header["alg"] != format.CompositeAlgorithm || header["typ"] != format.TypLicense || header["kid"] != issuerID {
		t.Fatalf("header %v", header)
	}
}
