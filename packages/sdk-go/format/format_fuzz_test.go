package format

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

const fuzzCallBudget = 2 * time.Second

var fuzzVectorsDir = filepath.Join("..", "..", "format", "vectors", "v1")

type fuzzVector struct {
	ID       string                     `json:"id"`
	Kind     string                     `json:"kind"`
	Build    string                     `json:"build"`
	Input    map[string]json.RawMessage `json:"input"`
	Expected struct {
		Result string `json:"result"`
	} `json:"expected"`
}

func (v fuzzVector) text(name string) string {
	var value string
	_ = json.Unmarshal(v.Input[name], &value)
	return value
}

func (v fuzzVector) texts(name string) []string {
	var values []string
	_ = json.Unmarshal(v.Input[name], &values)
	return values
}

func (v fuzzVector) counter(name string) int64 {
	var value int64
	_ = json.Unmarshal(v.Input[name], &value)
	return value
}

func (v fuzzVector) flag(name string) bool {
	var value bool
	_ = json.Unmarshal(v.Input[name], &value)
	return value
}

func loadFuzzVectors(f *testing.F, kind string) []fuzzVector {
	f.Helper()
	data, err := os.ReadFile(filepath.Join(fuzzVectorsDir, "index.json"))
	if err != nil {
		f.Fatal(err)
	}
	var index struct {
		Vectors []struct {
			Kind string `json:"kind"`
			File string `json:"file"`
		} `json:"vectors"`
	}
	if err := json.Unmarshal(data, &index); err != nil {
		f.Fatal(err)
	}
	var vectors []fuzzVector
	for _, entry := range index.Vectors {
		if entry.Kind != kind {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(fuzzVectorsDir, entry.File))
		if err != nil {
			f.Fatal(err)
		}
		var vector fuzzVector
		if err := json.Unmarshal(raw, &vector); err != nil {
			f.Fatal(err)
		}
		if vector.Build == "" {
			vectors = append(vectors, vector)
		}
	}
	if len(vectors) == 0 {
		f.Fatalf("no %s vectors in %s", kind, fuzzVectorsDir)
	}
	return vectors
}

func knownCode(err error, codes ...[]ErrorCode) bool {
	var failure *Error
	if !errors.As(err, &failure) {
		return false
	}
	for _, list := range codes {
		if slices.Contains(list, failure.Code) {
			return true
		}
	}
	return false
}

func timedCall(t *testing.T, input string, run func()) {
	t.Helper()
	started := time.Now()
	run()
	if elapsed := time.Since(started); elapsed > fuzzCallBudget {
		t.Fatalf("hang: %s for %d bytes", elapsed, len(input))
	}
}

func decodedSegment(token string, index int) []byte {
	parts := strings.Split(token, ".")
	if index >= len(parts) {
		return nil
	}
	decoded, err := base64.RawURLEncoding.DecodeString(parts[index])
	if err != nil {
		return nil
	}
	return decoded
}

func rootKeys(roots []string) []ed25519.PublicKey {
	var keys []ed25519.PublicKey
	for _, root := range roots {
		if len(root) < 43 {
			continue
		}
		data, err := base64.RawURLEncoding.DecodeString(root[len(root)-43:])
		if err == nil && len(data) == ed25519.PublicKeySize {
			keys = append(keys, ed25519.PublicKey(data))
		}
	}
	return keys
}

func stdlibVerifies(token string, keys ...ed25519.PublicKey) bool {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return false
	}
	signature, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return false
	}
	for _, key := range keys {
		if ed25519.Verify(key, []byte(parts[0]+"."+parts[1]), signature) {
			return true
		}
	}
	return false
}

func independentlyChained(bundle string, roots []string) error {
	parts, err := parseBundle(trimBundle(bundle), TypLicense)
	if err != nil {
		return errors.New("accepted a bundle that does not parse")
	}
	if !stdlibVerifies(parts.Certificate, rootKeys(roots)...) {
		return errors.New("accepted a certificate that no configured root signed")
	}
	var certificate struct {
		Cnf struct {
			JWK struct {
				X string `json:"x"`
			} `json:"jwk"`
		} `json:"cnf"`
	}
	if json.Unmarshal(decodedSegment(parts.Certificate, 1), &certificate) != nil {
		return errors.New("accepted a certificate whose payload is not JSON")
	}
	issuer, err := base64.RawURLEncoding.DecodeString(certificate.Cnf.JWK.X)
	if err != nil || len(issuer) != ed25519.PublicKeySize {
		return errors.New("accepted a certificate without an Ed25519 cnf key")
	}
	if !stdlibVerifies(parts.Leaf, ed25519.PublicKey(issuer)) {
		return errors.New("accepted a document that its issuer did not sign")
	}
	return nil
}

func bundleOptionsOf(vector fuzzVector) BundleOptions {
	return BundleOptions{
		Product:   vector.text("product"),
		Roots:     vector.texts("roots"),
		Instance:  vector.text("instance"),
		Now:       vector.counter("now"),
		Installed: vector.flag("installed"),
		FromFile:  vector.flag("fromFile"),
	}
}

func FuzzBundle(f *testing.F) {
	vectors := loadFuzzVectors(f, "bundle")
	var options []BundleOptions
	var seeds []string
	for _, vector := range vectors {
		if vector.text("leafTyp") != TypLicense {
			continue
		}
		options = append(options, bundleOptionsOf(vector))
		seeds = append(seeds, vector.text("bundle"))
	}
	for index, seed := range seeds {
		f.Add(seed, uint16(index))
	}
	f.Fuzz(func(t *testing.T, bundle string, choice uint16) {
		option := options[int(choice)%len(options)]
		var verification *LicenseVerification
		var err error
		timedCall(t, bundle, func() { verification, err = VerifyBundle(bundle, option) })
		if err != nil {
			if !knownCode(err, verifierErrors) {
				t.Fatalf("error outside the verifier catalog: %#v", err)
			}
			return
		}
		if len(trimBundle(bundle)) > limitBundleBytes {
			t.Fatalf("accepted a bundle of %d bytes over the %d byte cap", len(bundle), limitBundleBytes)
		}
		if problem := independentlyChained(bundle, option.Roots); problem != nil {
			t.Fatalf("%v: %q", problem, bundle)
		}
		if verification.Status == "" || !slices.Contains([]Status{StatusValid, StatusGrace, StatusExpired}, verification.Status) {
			t.Fatalf("status outside the catalog: %q", verification.Status)
		}
	})
}

var fuzzTyps = []string{
	TypIssuer, TypLicense, TypRevocation, TypArtifactManifest, TypBrand, TypEmissionReport, TypIssuerRequest,
	TypActivationRequest, TypRefreshRequest, TypDeactivationRequest, TypTrialRequest, TypTrialClaim,
}

func FuzzJWS(f *testing.F) {
	vectors := loadFuzzVectors(f, "revocation")
	type revocationCase struct {
		token   string
		options RevocationListOptions
	}
	var cases []revocationCase
	for _, vector := range vectors {
		cases = append(cases, revocationCase{
			token:   vector.text("token"),
			options: RevocationListOptions{Product: vector.text("product"), Roots: vector.texts("roots"), Mod: Mode(vector.text("mod")), Revocations: map[string]StoredRevocation{}},
		})
	}
	for index, item := range cases {
		f.Add(item.token, uint16(index))
		parts := strings.Split(item.token, "~")
		f.Add(parts[len(parts)-1], uint16(index+1))
	}
	for _, bundle := range loadFuzzVectors(f, "bundle")[:20] {
		for index, part := range strings.Split(bundle.text("bundle"), "~")[1:] {
			f.Add(part, uint16(index))
		}
	}
	f.Fuzz(func(t *testing.T, token string, choice uint16) {
		typ := fuzzTyps[int(choice)%len(fuzzTyps)]
		var parsed compactJWS
		var err error
		timedCall(t, token, func() { parsed, err = parseCompactJWS(token, typ) })
		if err == nil {
			if len(token) > limitJWSBytes {
				t.Fatalf("parsed a JWS of %d bytes over the %d byte cap", len(token), limitJWSBytes)
			}
			if !isID(parsed.kid) || len(parsed.signature) != ed25519SignatureBytes {
				t.Fatalf("parsed a JWS with kid %q and a %d byte signature", parsed.kid, len(parsed.signature))
			}
		} else if !knownCode(err, verifierErrors) {
			t.Fatalf("parse error outside the verifier catalog: %#v", err)
		}
		item := cases[int(choice)%len(cases)]
		var verified *RevocationListVerification
		timedCall(t, token, func() { verified, err = VerifyRevocationList(token, item.options) })
		if err != nil {
			if !knownCode(err, verifierErrors) {
				t.Fatalf("revocation error outside the verifier catalog: %#v", err)
			}
			return
		}
		for _, stored := range verified.Revocations {
			if stored.Token == token && !stdlibVerifies(token, rootKeys(item.options.Roots)...) {
				t.Fatalf("kept a revocation list that no configured root signed: %q", token)
			}
		}
	})
}

func FuzzRequestQR(f *testing.F) {
	for _, vector := range loadFuzzVectors(f, "qr") {
		f.Add(vector.text("text"))
	}
	for _, vector := range loadFuzzVectors(f, "request")[:10] {
		if text, err := encodeRequestQR(vector.text("token")); err == nil {
			f.Add(text)
		}
	}
	f.Add(qrPrefix)
	f.Fuzz(func(t *testing.T, text string) {
		var token string
		var err error
		timedCall(t, text, func() { token, err = DecodeRequestQR(text) })
		if err != nil {
			if !knownCode(err, verifierErrors) {
				t.Fatalf("error outside the verifier catalog: %#v", err)
			}
			return
		}
		if len(token) > limitQRDecompressedBytes || !utf8.ValidString(token) || !jwsTextPattern.MatchString(token) {
			t.Fatalf("decoded a token of %d bytes outside the grammar", len(token))
		}
		again, err := encodeRequestQR(token)
		if err != nil {
			return
		}
		roundTrip, err := DecodeRequestQR(again)
		if err != nil || roundTrip != token {
			t.Fatalf("the decoded token does not survive a round trip: %v", err)
		}
	})
}

type requestCase struct {
	typ        string
	product    string
	mode       Mode
	channel    RequestChannel
	now        int64
	seenHashes []string
}

func (c requestCase) verify(token string) (RequestClaims, string, error) {
	switch c.typ {
	case TypActivationRequest:
		verified, err := VerifyActivationRequest(token, ActivationRequestOptions{Product: c.product, Mode: c.mode, Channel: c.channel, Now: c.now, SeenHashes: c.seenHashes})
		return verified.Claims.RequestClaims, verified.JKT, err
	case TypRefreshRequest:
		verified, err := VerifyRefreshRequest(token, RefreshRequestOptions{Product: c.product, Channel: c.channel, Now: c.now, SeenHashes: c.seenHashes})
		return verified.Claims.RequestClaims, verified.JKT, err
	case TypDeactivationRequest:
		verified, err := VerifyDeactivationRequest(token, DeactivationRequestOptions{Product: c.product, Channel: c.channel, Now: c.now, SeenHashes: c.seenHashes})
		return verified.Claims.RequestClaims, verified.JKT, err
	case TypTrialRequest:
		verified, err := VerifyTrialRequest(token, TrialRequestOptions{Product: c.product, Now: c.now})
		return verified.Claims.RequestClaims, verified.JKT, err
	case TypTrialClaim:
		verified, err := VerifyTrialClaim(token, TrialClaimOptions{Product: c.product, Now: c.now, SeenHashes: c.seenHashes})
		return verified.Claims.RequestClaims, verified.JKT, err
	default:
		verified, err := VerifyIssuerRequest(token, IssuerRequestOptions{Product: c.product, Mode: c.mode, Now: c.now, SeenHashes: c.seenHashes})
		return verified.Claims.RequestClaims, verified.JKT, err
	}
}

func independentlySigned(token string, claims RequestClaims, jkt string) error {
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return errors.New("accepted a token without three segments")
	}
	x, err := base64.RawURLEncoding.DecodeString(claims.JWK.X)
	if err != nil || len(x) != ed25519.PublicKeySize {
		return errors.New("accepted a jwk whose x is not an Ed25519 key")
	}
	signature, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || !ed25519.Verify(ed25519.PublicKey(x), []byte(parts[0]+"."+parts[1]), signature) {
		return errors.New("accepted a signature that the stdlib does not verify")
	}
	thumbprint, err := Thumbprint(ed25519.PublicKey(x))
	if err != nil || thumbprint != jkt {
		return errors.New("accepted a kid that is not the thumbprint of the jwk")
	}
	var header struct {
		Kid string `json:"kid"`
	}
	if json.Unmarshal(decodedSegment(token, 0), &header) != nil || header.Kid != jkt {
		return errors.New("accepted a header kid that is not the jwk thumbprint")
	}
	return nil
}

func FuzzOfflineRequest(f *testing.F) {
	var cases []requestCase
	for _, vector := range loadFuzzVectors(f, "request") {
		typ := vector.text("typ")
		if !slices.Contains([]string{TypActivationRequest, TypRefreshRequest, TypDeactivationRequest, TypTrialRequest, TypTrialClaim, TypIssuerRequest}, typ) {
			continue
		}
		item := requestCase{typ: typ, product: vector.text("product"), mode: Mode(vector.text("mod")), channel: RequestChannel(vector.text("channel")), now: vector.counter("now"), seenHashes: vector.texts("seenHashes")}
		if item.seenHashes == nil {
			item.seenHashes = []string{}
		}
		if item.channel == "" {
			item.channel = ChannelFile
		}
		cases = append(cases, item)
		f.Add(vector.text("token"), uint16(len(cases)-1))
	}
	f.Fuzz(func(t *testing.T, token string, choice uint16) {
		item := cases[int(choice)%len(cases)]
		var claims RequestClaims
		var jkt string
		var err error
		timedCall(t, token, func() { claims, jkt, err = item.verify(token) })
		if err != nil {
			if !knownCode(err, verifierErrors, requestErrors) {
				t.Fatalf("error outside the catalogs: %#v", err)
			}
			return
		}
		if problem := independentlySigned(token, claims, jkt); problem != nil {
			t.Fatal(problem)
		}
		if claims.Aud != item.product {
			t.Fatalf("accepted aud %q for product %q", claims.Aud, item.product)
		}
		if claims.Iat > item.now+requestFutureToleranceSecs {
			t.Fatalf("accepted iat %d from the future of %d", claims.Iat, item.now)
		}
		if slices.Contains(item.seenHashes, RequestFingerprint(token)) && item.typ != TypTrialRequest {
			t.Fatal("accepted a request already seen")
		}
		if bytes.Contains([]byte(token), []byte{0}) {
			t.Fatal("accepted a token with a NUL byte")
		}
	})
}
