package format

import (
	"crypto/sha256"
	"encoding/hex"
	"slices"
	"strconv"
	"strings"
)

const (
	HeaderInstanceKey       = "Marquekey-Instance-Key"
	HeaderInstanceLicense   = "Marquekey-Instance-License"
	HeaderInstanceTimestamp = "Marquekey-Instance-Timestamp"
	HeaderInstanceNonce     = "Marquekey-Instance-Nonce"
	HeaderInstanceSignature = "Marquekey-Instance-Signature"
	HeaderInstanceEpoch     = "Marquekey-Instance-Epoch"
)

type SignInstanceRequestInput struct {
	Method  string
	URL     string
	Body    []byte
	License string
	Epoch   int64
	Key     *SeedKey
	Now     int64
	Nonce   string
}

type VerifyInstanceRequestInput struct {
	Method  string
	URL     string
	Body    []byte
	Headers map[string][]string
	JWK     JWK
	Now     int64
}

type SignedInstanceHeaders struct {
	License   string
	JKT       string
	Epoch     int64
	Timestamp int64
	Nonce     string
	Signature string
}

type VerifiedInstanceRequest struct {
	License     string
	JKT         string
	Epoch       int64
	Timestamp   int64
	Nonce       string
	Fingerprint string
}

type InstanceRequestFingerprintInput struct {
	Method  string
	URL     string
	Body    []byte
	Headers map[string]string
}

type canonFields struct {
	method    string
	target    string
	license   string
	jkt       string
	epoch     int64
	timestamp int64
	nonce     string
	body      []byte
}

func canonicalMethod(method string) (string, error) {
	upper := strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' {
			return r - 'a' + 'A'
		}
		return r
	}, method)
	if !methodPattern.MatchString(upper) {
		return "", fail(ErrMalformed)
	}
	return upper, nil
}

func targetOf(url string) (string, error) {
	path, _, _ := strings.Cut(url, "?")
	anchor := strings.Index(path, instanceTargetAnchor)
	if anchor < 0 || !targetPattern.MatchString(url) || strings.Contains(url, "#") {
		return "", fail(ErrMalformed)
	}
	route := strings.TrimRight(path[anchor+len(instanceTargetAnchor):], "/")
	if slices.Contains(unsignedInstanceRoutes, route) {
		return "", fail(ErrMalformed)
	}
	return url[anchor:], nil
}

func readDecimal(text string) (int64, error) {
	if !decimalPattern.MatchString(text) || len(text) > 16 {
		return 0, fail(ErrMalformed)
	}
	value, err := strconv.ParseInt(text, 10, 64)
	if err != nil || !isCounter(value) {
		return 0, fail(ErrMalformed)
	}
	return value, nil
}

func canonOf(fields canonFields) []byte {
	digest := sha256.Sum256(fields.body)
	return []byte(strings.Join([]string{
		canonVersion,
		fields.method,
		fields.target,
		fields.license,
		fields.jkt,
		strconv.FormatInt(fields.epoch, 10),
		strconv.FormatInt(fields.timestamp, 10),
		fields.nonce,
		hex.EncodeToString(digest[:]),
	}, "\n"))
}

func fingerprintOf(canon []byte) string {
	digest := sha256.Sum256(canon)
	return encodeBase64url(digest[:])
}

func headerOf(headers map[string][]string, name string) (string, error) {
	var values []string
	for key, entries := range headers {
		if strings.EqualFold(key, name) {
			values = append(values, entries...)
		}
	}
	if len(values) != 1 {
		return "", fail(ErrMalformed)
	}
	return values[0], nil
}

func ReadInstanceRequestHeaders(headers map[string][]string) (SignedInstanceHeaders, error) {
	var result SignedInstanceHeaders
	texts := map[string]string{}
	for _, name := range []string{HeaderInstanceKey, HeaderInstanceLicense, HeaderInstanceTimestamp, HeaderInstanceNonce, HeaderInstanceSignature, HeaderInstanceEpoch} {
		value, err := headerOf(headers, name)
		if err != nil {
			return result, err
		}
		texts[name] = value
	}
	timestamp, err := readDecimal(texts[HeaderInstanceTimestamp])
	if err != nil {
		return result, err
	}
	epoch, err := readDecimal(texts[HeaderInstanceEpoch])
	if err != nil {
		return result, err
	}
	result = SignedInstanceHeaders{
		License:   texts[HeaderInstanceLicense],
		JKT:       texts[HeaderInstanceKey],
		Epoch:     epoch,
		Timestamp: timestamp,
		Nonce:     texts[HeaderInstanceNonce],
		Signature: texts[HeaderInstanceSignature],
	}
	if !isThumbprint(result.JKT) || !isID(result.License) || !noncePattern.MatchString(result.Nonce) || !isEncodedBytes(result.Signature, compositeSignatureBytes) {
		return SignedInstanceHeaders{}, fail(ErrMalformed)
	}
	return result, nil
}

func SignInstanceRequest(input SignInstanceRequestInput) (map[string]string, error) {
	if !isID(input.License) || !isCounter(input.Epoch) || input.Key == nil {
		return nil, fail(ErrMalformed)
	}
	if !isCounter(input.Now) {
		return nil, fail(ErrInvalidConfig)
	}
	jkt, err := Thumbprint(input.Key.PublicKeyBytes())
	if err != nil {
		return nil, err
	}
	nonce, err := newNonce(input.Nonce)
	if err != nil {
		return nil, err
	}
	method, err := canonicalMethod(input.Method)
	if err != nil {
		return nil, err
	}
	target, err := targetOf(input.URL)
	if err != nil {
		return nil, err
	}
	canon := canonOf(canonFields{method: method, target: target, license: input.License, jkt: jkt, epoch: input.Epoch, timestamp: input.Now, nonce: nonce, body: input.Body})
	signature, err := Sign(input.Key, DomainInstanceRequest, canon)
	if err != nil {
		return nil, err
	}
	return map[string]string{
		HeaderInstanceKey:       jkt,
		HeaderInstanceLicense:   input.License,
		HeaderInstanceTimestamp: strconv.FormatInt(input.Now, 10),
		HeaderInstanceNonce:     nonce,
		HeaderInstanceSignature: signature,
		HeaderInstanceEpoch:     strconv.FormatInt(input.Epoch, 10),
	}, nil
}

func VerifyInstanceRequest(input VerifyInstanceRequestInput) (VerifiedInstanceRequest, error) {
	if !isCounter(input.Now) {
		return VerifiedInstanceRequest{}, fail(ErrInvalidConfig)
	}
	publicKey, err := input.JWK.PublicKey()
	if err != nil {
		return VerifiedInstanceRequest{}, err
	}
	headers, err := ReadInstanceRequestHeaders(input.Headers)
	if err != nil {
		return VerifiedInstanceRequest{}, err
	}
	method, err := canonicalMethod(input.Method)
	if err != nil {
		return VerifiedInstanceRequest{}, err
	}
	target, err := targetOf(input.URL)
	if err != nil {
		return VerifiedInstanceRequest{}, err
	}
	if input.Now-headers.Timestamp > clockToleranceSeconds || headers.Timestamp-input.Now > clockToleranceSeconds {
		return VerifiedInstanceRequest{}, &Error{Code: ErrClockSkew, Timestamp: headers.Timestamp}
	}
	jkt, err := Thumbprint(publicKey)
	if err != nil || jkt != headers.JKT {
		return VerifiedInstanceRequest{}, fail(ErrBadSignature)
	}
	signature, err := decodeBase64url(headers.Signature)
	if err != nil {
		return VerifiedInstanceRequest{}, err
	}
	canon := canonOf(canonFields{method: method, target: target, license: headers.License, jkt: headers.JKT, epoch: headers.Epoch, timestamp: headers.Timestamp, nonce: headers.Nonce, body: input.Body})
	if err := verifyComposite(publicKey, DomainInstanceRequest, canon, signature); err != nil {
		return VerifiedInstanceRequest{}, err
	}
	return VerifiedInstanceRequest{License: headers.License, JKT: headers.JKT, Epoch: headers.Epoch, Timestamp: headers.Timestamp, Nonce: headers.Nonce, Fingerprint: fingerprintOf(canon)}, nil
}

func InstanceRequestFingerprint(input InstanceRequestFingerprintInput) (string, error) {
	multi := make(map[string][]string, len(input.Headers))
	for name, value := range input.Headers {
		multi[name] = []string{value}
	}
	headers, err := ReadInstanceRequestHeaders(multi)
	if err != nil {
		return "", err
	}
	method, err := canonicalMethod(input.Method)
	if err != nil {
		return "", err
	}
	target, err := targetOf(input.URL)
	if err != nil {
		return "", err
	}
	canon := canonOf(canonFields{method: method, target: target, license: headers.License, jkt: headers.JKT, epoch: headers.Epoch, timestamp: headers.Timestamp, nonce: headers.Nonce, body: input.Body})
	return fingerprintOf(canon), nil
}
