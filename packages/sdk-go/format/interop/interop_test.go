package interop

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"strconv"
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

func key(name string) ed25519.PrivateKey {
	seed := sha256.Sum256([]byte("marquekey-go-interop/" + name))
	return ed25519.NewKeyFromSeed(seed[:])
}

func public(private ed25519.PrivateKey) ed25519.PublicKey {
	return private.Public().(ed25519.PublicKey)
}

type chain struct {
	root        string
	rootKid     string
	certificate string
	issuer      ed25519.PrivateKey
}

func newChain(t *testing.T, rootKey, issuerKey ed25519.PrivateKey, capability string) chain {
	t.Helper()
	root, err := format.EncodePublicKey(format.ModeLive, public(rootKey))
	check(t, err)
	rootKid, err := format.Thumbprint(public(rootKey))
	check(t, err)
	jwk, err := format.PublicKeyToJWK(public(issuerKey))
	check(t, err)
	certificate, err := format.SignCertificate(format.CertificateClaims{
		Iss: rootKid, Sub: issuerID, Aud: product, Mod: format.ModeLive, Cnf: format.CertificateCnf{JWK: jwk},
		Iat: now - 86400, Nbf: now - 86400, Exp: now + 400*86400, Grace: 30 * 86400,
		Cap: []string{capability}, Features: []string{"sso"}, Limits: map[string]int64{"seats": 100},
		Mdl: 400 * 86400, Mac: 10,
	}, rootKey)
	if err != nil {
		t.Fatal(err)
	}
	return chain{root: root, rootKid: rootKid, certificate: certificate, issuer: issuerKey}
}

func licenseClaims() format.LicenseClaims {
	return format.LicenseClaims{
		Iss: issuerID, Aud: product, Sub: "lic_01JB7R1N8C", Jti: "doc_01JB7S3T5V", Mod: format.ModeLive,
		Cnf: format.LicenseCnf{Jkt: thumbprint(public(key("instance")))},
		Iat: now, Nbf: now - 300, Exp: now + 30*86400, Grace: 7 * 86400,
		Plan: "plan_1", Cus: "cus_1", Features: []string{"sso"}, Limits: map[string]int64{"seats": 5},
		Src: "https://licenses.example.com",
	}
}

func thumbprint(publicKey []byte) string {
	digest := sha256.Sum256([]byte(`{"crv":"Ed25519","kty":"OKP","x":"` + encoding.EncodeToString(publicKey) + `"}`))
	return encoding.EncodeToString(digest[:])
}

func signRaw(header, payload string, private ed25519.PrivateKey) string {
	input := encoding.EncodeToString([]byte(header)) + "." + encoding.EncodeToString([]byte(payload))
	return input + "." + encoding.EncodeToString(ed25519.Sign(private, []byte(input)))
}

func payloadOf(t *testing.T, token string) string {
	t.Helper()
	raw, err := encoding.DecodeString(strings.Split(token, ".")[1])
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func parse(token string, publicKey ed25519.PublicKey) (*jwt.Token, error) {
	return jwt.Parse(
		token,
		func(*jwt.Token) (any, error) { return publicKey, nil },
		jwt.WithValidMethods([]string{"EdDSA"}),
		jwt.WithTimeFunc(func() time.Time { return time.Unix(now, 0) }),
	)
}

func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func codeOf(err error) format.ErrorCode {
	var formatErr *format.Error
	if errors.As(err, &formatErr) {
		return formatErr.Code
	}
	return ""
}

func TestTheLibraryVerifiesTheSignatureOfEveryDocumentWeSign(t *testing.T) {
	rootKey := key("root")
	issued := newChain(t, rootKey, key("issuer"), format.CapabilityLicenseIssue)
	license, err := format.SignLicense(licenseClaims(), issued.issuer)
	if err != nil {
		t.Fatal(err)
	}
	bundle, err := format.FormatBundle(format.BundleParts{LeafTyp: format.TypLicense, Certificate: issued.certificate, Leaf: license})
	check(t, err)
	verification, err := format.VerifyBundle(bundle, format.BundleOptions{Product: product, Roots: []string{issued.root}, Now: now})
	if err != nil || verification.Status != format.StatusValid {
		t.Fatalf("our verifier: %+v %v", verification, err)
	}
	signer := newChain(t, rootKey, key("signer"), format.CapabilityArtifactSign)
	manifest, err := format.SignArtifactManifest(format.ArtifactManifestClaims{
		Iss: issuerID, Aud: product, Mod: format.ModeLive, Sub: release, Name: "cli", Iat: now, Exp: now + 86400,
		Version: "1.0.0", Channel: "stable", Pub: now - 60, Files: []format.ArtifactFile{{Path: "bin/app", Size: 1, SHA256: strings.Repeat("a", 64)}},
	}, signer.issuer)
	if err != nil {
		t.Fatal(err)
	}
	revocation, err := format.SignRevocation(format.RevocationClaims{Iss: issued.rootKid, Aud: product, Mod: format.ModeLive, Iat: now, Seq: 1}, rootKey)
	if err != nil {
		t.Fatal(err)
	}
	activation, err := format.CreateActivationRequest(format.CreateActivationRequestInput{
		CreateRequestInput: format.CreateRequestInput{Key: key("instance"), Product: product, Now: now},
		Mode:               format.ModeLive, Credential: format.LicenseCredential{ActivationCode: "ABCD-EFGH"}, Epoch: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	documents := map[string]struct {
		token string
		key   ed25519.PublicKey
	}{
		"certificate": {issued.certificate, public(rootKey)},
		"license":     {license, public(issued.issuer)},
		"manifest":    {manifest, public(signer.issuer)},
		"revocation":  {revocation, public(rootKey)},
		"request":     {activation.Token, public(key("instance"))},
	}
	for name, document := range documents {
		if _, err := parse(document.token, document.key); err != nil {
			t.Errorf("%s: %v", name, err)
		}
		if _, err := parse(document.token, public(key("other"))); err == nil {
			t.Errorf("%s verifies with another key", name)
		}
	}
}

func TestTheLibraryReadsTheRegisteredClaimsOfALicense(t *testing.T) {
	issued := newChain(t, key("root"), key("issuer"), format.CapabilityLicenseIssue)
	claims := licenseClaims()
	license, err := format.SignLicense(claims, issued.issuer)
	if err != nil {
		t.Fatal(err)
	}
	token, err := parse(license, public(issued.issuer))
	if err != nil {
		t.Fatal(err)
	}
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
	if token.Header["typ"] != format.TypLicense {
		t.Fatalf("typ %v", token.Header["typ"])
	}
}

func TestTheLibraryAcceptsLicensesThatOurVerifierRejects(t *testing.T) {
	issued := newChain(t, key("root"), key("issuer"), format.CapabilityLicenseIssue)
	attacker := newChain(t, key("attacker-root"), key("attacker-issuer"), format.CapabilityLicenseIssue)
	forged, err := format.SignLicense(licenseClaims(), attacker.issuer)
	if err != nil {
		t.Fatal(err)
	}
	genuine, err := format.SignLicense(licenseClaims(), issued.issuer)
	check(t, err)
	payload := payloadOf(t, genuine)
	header := func(typ string) string {
		return `{"alg":"EdDSA","typ":"` + typ + `","kid":"` + issuerID + `"}`
	}
	cases := []struct {
		name        string
		certificate string
		leaf        string
		libraryKey  ed25519.PublicKey
		code        format.ErrorCode
	}{
		{"leaf checked with the key of a certificate from another root", attacker.certificate, forged, public(attacker.issuer), format.ErrUnknownRoot},
		{"typ JWT", issued.certificate, signRaw(header("JWT"), payload, issued.issuer), public(issued.issuer), format.ErrTypMismatch},
		{"crit header", issued.certificate, signRaw(`{"alg":"EdDSA","typ":"license+jwt","kid":"`+issuerID+`","crit":["exp"]}`, payload, issued.issuer), public(issued.issuer), format.ErrCritPresent},
		{"duplicate aud", issued.certificate, signRaw(header(format.TypLicense), `{"aud":"prod_other",`+payload[1:], issued.issuer), public(issued.issuer), format.ErrMalformed},
		{"fractional exp", issued.certificate, signRaw(header(format.TypLicense), strings.Replace(payload, `"exp":`+strconv.FormatInt(now+30*86400, 10), `"exp":`+strconv.FormatInt(now+30*86400, 10)+`.5`, 1), issued.issuer), public(issued.issuer), format.ErrMalformed},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := parse(tc.leaf, tc.libraryKey); err != nil {
				t.Fatalf("library rejects: %v", err)
			}
			bundle := "mkb1~" + tc.certificate + "~" + tc.leaf
			_, err := format.VerifyBundle(bundle, format.BundleOptions{Product: product, Roots: []string{issued.root}, Now: now})
			if codeOf(err) != tc.code {
				t.Fatalf("our verifier: %v, want %s", err, tc.code)
			}
		})
	}
}

func TestTheLibraryAcceptsASmallOrderKeyThatOurVerifierRejects(t *testing.T) {
	identity := make([]byte, 32)
	identity[0] = 1
	x := encoding.EncodeToString(identity)
	header := `{"alg":"EdDSA","typ":"activation-request+jwt","kid":"` + thumbprint(identity) + `"}`
	payload := `{"jwk":{"kty":"OKP","crv":"Ed25519","x":"` + x + `"},"aud":"` + product +
		`","nonce":"BpPBGb65FgFvwe0T6_LS4Q","iat":1792310400,"mod":"live","alc":"ePMyN9sDgBh3xf_pnjurIKBBnVOfIFucd3i462jWfqQ","epoch":1}`
	signature := make([]byte, 64)
	signature[0] = 1
	token := encoding.EncodeToString([]byte(header)) + "." + encoding.EncodeToString([]byte(payload)) + "." + encoding.EncodeToString(signature)
	if _, err := parse(token, ed25519.PublicKey(identity)); err != nil {
		t.Fatalf("library rejects the universal signature: %v", err)
	}
	_, err := format.VerifyActivationRequest(token, format.ActivationRequestOptions{Product: product, Mode: format.ModeLive, Channel: format.ChannelNetwork, Now: now})
	if codeOf(err) != format.ErrBadSignature {
		t.Fatalf("our verifier: %v", err)
	}
}
