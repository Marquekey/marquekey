package format

import (
	"crypto/rand"
	"slices"
	"strings"
)

type RequestChannel string

const (
	ChannelNetwork RequestChannel = "network"
	ChannelFile    RequestChannel = "file"
)

type RequestClaims struct {
	JWK   JWK    `json:"jwk"`
	Aud   string `json:"aud"`
	Nonce string `json:"nonce"`
	Iat   int64  `json:"iat"`
}

type InstanceReport struct {
	Version string            `json:"version,omitempty"`
	Labels  map[string]string `json:"labels,omitempty"`
	Usage   map[string]int64  `json:"usage,omitempty"`
}

type ActivationRequestClaims struct {
	RequestClaims
	Mod      Mode   `json:"mod"`
	Lkh      string `json:"lkh,omitempty"`
	Alc      string `json:"alc,omitempty"`
	Epoch    int64  `json:"epoch"`
	Takeover bool   `json:"takeover,omitempty"`
	Hostname string `json:"hostname,omitempty"`
	InstanceReport
}

type RefreshRequestClaims struct {
	RequestClaims
	Sub      string `json:"sub"`
	Epoch    int64  `json:"epoch"`
	Takeover bool   `json:"takeover,omitempty"`
	InstanceReport
}

type DeactivationRequestClaims struct {
	RequestClaims
	Sub   string `json:"sub"`
	Epoch int64  `json:"epoch"`
}

type TrialRequestClaims struct {
	RequestClaims
	Epoch     int64  `json:"epoch"`
	ReturnURL string `json:"returnUrl"`
	Email     string `json:"email,omitempty"`
	Version   string `json:"version,omitempty"`
}

type TrialClaimRequestClaims struct {
	RequestClaims
}

type IssuerRequestWant struct {
	Cap      []string         `json:"cap"`
	Features []string         `json:"features"`
	Limits   map[string]int64 `json:"limits"`
	Mdl      int64            `json:"mdl"`
	Mac      int64            `json:"mac"`
}

type IssuerRequestClaims struct {
	RequestClaims
	Mod  Mode              `json:"mod"`
	Sub  string            `json:"sub,omitempty"`
	Name string            `json:"name,omitempty"`
	Want IssuerRequestWant `json:"want"`
}

type ActivationState struct {
	Epoch   int64
	LastIat int64
}

type VerifiedRequest[C any] struct {
	Claims      C
	JKT         string
	Fingerprint string
}

type ActivationRequestOptions struct {
	Product    string
	Mode       Mode
	Channel    RequestChannel
	Now        int64
	SeenHashes []string
	Activation *ActivationState
}

type RefreshRequestOptions struct {
	Product    string
	Channel    RequestChannel
	Now        int64
	SeenHashes []string
	Activation *ActivationState
}

type DeactivationRequestOptions struct {
	Product    string
	Channel    RequestChannel
	Now        int64
	SeenHashes []string
}

type TrialRequestOptions struct {
	Product string
	Now     int64
}

type TrialClaimOptions struct {
	Product    string
	Now        int64
	SeenHashes []string
}

type IssuerRequestOptions struct {
	Product    string
	Mode       Mode
	Now        int64
	SeenHashes []string
}

func RequestFingerprint(token string) string {
	return sha256Base64url([]byte(token))
}

func LicenseKeyHash(licenseKey string) (string, error) {
	normalized := strings.Map(func(r rune) rune {
		if r == ' ' || r == '\t' || r == '\r' || r == '\n' {
			return -1
		}
		return r
	}, licenseKey)
	if normalized == "" {
		return "", fail(ErrMalformed)
	}
	return sha256Base64url([]byte(normalized)), nil
}

func ActivationCodeHash(activationCode string) (string, error) {
	normalized := strings.Map(func(r rune) rune {
		switch {
		case r == ' ' || r == '\t' || r == '\r' || r == '\n' || r == '-':
			return -1
		case r >= 'a' && r <= 'z':
			return r - 'a' + 'A'
		}
		return r
	}, activationCode)
	if normalized == "" {
		return "", fail(ErrMalformed)
	}
	return sha256Base64url([]byte(normalized)), nil
}

func readRequestClaims(payload *jsonObject) (RequestClaims, error) {
	jwk, _, err := jwkFromClaim(payload.claim("jwk"))
	if err != nil {
		return RequestClaims{}, err
	}
	claims := RequestClaims{JWK: jwk}
	if claims.Aud, err = readID(payload.claim("aud")); err != nil {
		return RequestClaims{}, err
	}
	if claims.Nonce, err = readNonce(payload.claim("nonce")); err != nil {
		return RequestClaims{}, err
	}
	if claims.Iat, err = readInteger(payload.claim("iat")); err != nil {
		return RequestClaims{}, err
	}
	return claims, nil
}

func readOptional[T any](payload *jsonObject, name string, target *T, read func(any) (T, error)) error {
	value, ok := payload.get(name)
	if !ok {
		return nil
	}
	parsed, err := read(value)
	if err != nil {
		return err
	}
	*target = parsed
	return nil
}

var labelRule = mapValueRule[string]{
	read: func(value any) (string, bool) {
		text, ok := value.(string)
		return text, ok && printablePattern.MatchString(text)
	},
	maxBytes: func(text string) bool { return len(text) <= limitLabelValueBytes },
}

func readInstanceReport(payload *jsonObject) (InstanceReport, error) {
	var report InstanceReport
	err := readOptional(payload, "version", &report.Version, func(value any) (string, error) {
		return readPrintable(value, limitVersionBytes)
	})
	if err != nil {
		return report, err
	}
	err = readOptional(payload, "labels", &report.Labels, func(value any) (map[string]string, error) {
		return readKeyedMap(value, limitLabels, labelRule)
	})
	if err != nil {
		return report, err
	}
	err = readOptional(payload, "usage", &report.Usage, func(value any) (map[string]int64, error) {
		return readKeyedMap(value, limitUsage, counterRule)
	})
	return report, err
}

func readActivationRequest(payload *jsonObject) (ActivationRequestClaims, error) {
	common, err := readRequestClaims(payload)
	if err != nil {
		return ActivationRequestClaims{}, err
	}
	claims := ActivationRequestClaims{RequestClaims: common}
	if claims.Mod, err = readMode(payload.claim("mod")); err != nil {
		return claims, err
	}
	if claims.Epoch, err = readInteger(payload.claim("epoch")); err != nil {
		return claims, err
	}
	if err = readOptional(payload, "takeover", &claims.Takeover, readBoolean); err != nil {
		return claims, err
	}
	if err = readOptional(payload, "lkh", &claims.Lkh, readThumbprint); err != nil {
		return claims, err
	}
	if err = readOptional(payload, "alc", &claims.Alc, readThumbprint); err != nil {
		return claims, err
	}
	if payload.has("lkh") == payload.has("alc") {
		return claims, fail(ErrMalformed)
	}
	err = readOptional(payload, "hostname", &claims.Hostname, func(value any) (string, error) {
		return readPrintable(value, limitHostnameBytes)
	})
	if err != nil {
		return claims, err
	}
	claims.InstanceReport, err = readInstanceReport(payload)
	return claims, err
}

func readRefreshRequest(payload *jsonObject) (RefreshRequestClaims, error) {
	common, err := readRequestClaims(payload)
	if err != nil {
		return RefreshRequestClaims{}, err
	}
	claims := RefreshRequestClaims{RequestClaims: common}
	if claims.Sub, err = readID(payload.claim("sub")); err != nil {
		return claims, err
	}
	if claims.Epoch, err = readInteger(payload.claim("epoch")); err != nil {
		return claims, err
	}
	if err = readOptional(payload, "takeover", &claims.Takeover, readBoolean); err != nil {
		return claims, err
	}
	claims.InstanceReport, err = readInstanceReport(payload)
	return claims, err
}

func readDeactivationRequest(payload *jsonObject) (DeactivationRequestClaims, error) {
	common, err := readRequestClaims(payload)
	if err != nil {
		return DeactivationRequestClaims{}, err
	}
	claims := DeactivationRequestClaims{RequestClaims: common}
	if claims.Sub, err = readID(payload.claim("sub")); err != nil {
		return claims, err
	}
	claims.Epoch, err = readInteger(payload.claim("epoch"))
	return claims, err
}

func readTrialRequest(payload *jsonObject) (TrialRequestClaims, error) {
	common, err := readRequestClaims(payload)
	if err != nil {
		return TrialRequestClaims{}, err
	}
	claims := TrialRequestClaims{RequestClaims: common}
	if claims.Epoch, err = readInteger(payload.claim("epoch")); err != nil {
		return claims, err
	}
	returnURL, ok := payload.claim("returnUrl").(string)
	if !ok || !isSourceURL(returnURL) {
		return claims, fail(ErrMalformed)
	}
	claims.ReturnURL = returnURL
	err = readOptional(payload, "email", &claims.Email, func(value any) (string, error) {
		email, err := readString(value, limitEmailBytes)
		if err != nil {
			return "", err
		}
		if !emailPattern.MatchString(email) {
			return "", fail(ErrMalformed)
		}
		return email, nil
	})
	if err != nil {
		return claims, err
	}
	err = readOptional(payload, "version", &claims.Version, func(value any) (string, error) {
		return readPrintable(value, limitVersionBytes)
	})
	return claims, err
}

func readTrialClaim(payload *jsonObject) (TrialClaimRequestClaims, error) {
	common, err := readRequestClaims(payload)
	return TrialClaimRequestClaims{RequestClaims: common}, err
}

func readCapability(value any) (string, error) {
	if text, ok := value.(string); ok && slices.Contains(issuerCapabilities, text) {
		return text, nil
	}
	return "", fail(ErrMalformed)
}

func readIssuerRequest(payload *jsonObject) (IssuerRequestClaims, error) {
	want, err := readObject(payload.claim("want"))
	if err != nil {
		return IssuerRequestClaims{}, err
	}
	common, err := readRequestClaims(payload)
	if err != nil {
		return IssuerRequestClaims{}, err
	}
	claims := IssuerRequestClaims{RequestClaims: common}
	if claims.Mod, err = readMode(payload.claim("mod")); err != nil {
		return claims, err
	}
	if claims.Want.Cap, err = readUniqueList(want.claim("cap"), limitCapabilities, readCapability); err != nil {
		return claims, err
	}
	if claims.Want.Features, err = readCeilingFeatures(want.claim("features")); err != nil {
		return claims, err
	}
	if claims.Want.Limits, err = readLimits(want.claim("limits")); err != nil {
		return claims, err
	}
	if claims.Want.Mdl, err = readInteger(want.claim("mdl")); err != nil {
		return claims, err
	}
	if claims.Want.Mac, err = readInteger(want.claim("mac")); err != nil {
		return claims, err
	}
	if err = readOptional(payload, "sub", &claims.Sub, readIssuerID); err != nil {
		return claims, err
	}
	err = readOptional(payload, "name", &claims.Name, func(value any) (string, error) {
		return readString(value, limitNameBytes)
	})
	return claims, err
}

type requestRules struct {
	typ         string
	product     string
	now         int64
	seenHashes  []string
	checkReplay bool
	lifetime    int64
	mode        Mode
	checkMode   bool
}

type requestCommon interface {
	common() RequestClaims
}

func (c RequestClaims) common() RequestClaims {
	return c
}

func channelLifetime(channel RequestChannel) (int64, error) {
	switch channel {
	case ChannelNetwork:
		return networkRequestLifetime, nil
	case ChannelFile:
		return fileRequestLifetime, nil
	}
	return 0, fail(ErrInvalidConfig)
}

func isFingerprintList(hashes []string) bool {
	if len(hashes) > limitSeenHashes {
		return false
	}
	for _, hash := range hashes {
		if !isThumbprint(hash) {
			return false
		}
	}
	return true
}

func verifyRequest[C requestCommon](token string, rules requestRules, read func(*jsonObject) (C, error), modeOf func(C) Mode) (VerifiedRequest[C], error) {
	var empty VerifiedRequest[C]
	if !isCounter(rules.now) || !isID(rules.product) || rules.checkReplay && !isFingerprintList(rules.seenHashes) {
		return empty, fail(ErrInvalidConfig)
	}
	jws, err := parseCompactJWS(token, rules.typ)
	if err != nil {
		return empty, err
	}
	_, publicKey, err := jwkFromClaim(jws.payload.claim("jwk"))
	if err != nil {
		return empty, err
	}
	jkt, err := Thumbprint(publicKey)
	if err != nil {
		return empty, err
	}
	if jws.kid != jkt {
		return empty, fail(ErrMalformed)
	}
	if err := jws.verify(publicKey); err != nil {
		return empty, err
	}
	claims, err := read(jws.payload)
	if err != nil {
		return empty, err
	}
	common := claims.common()
	if common.Aud != rules.product {
		return empty, fail(ErrWrongAudience)
	}
	if rules.checkMode && modeOf(claims) != rules.mode {
		return empty, fail(ErrModeMismatch)
	}
	if common.Iat > rules.now+requestFutureToleranceSecs || rules.now >= common.Iat+rules.lifetime {
		return empty, fail(ErrExpiredRequest)
	}
	fingerprint := RequestFingerprint(token)
	if rules.checkReplay && slices.Contains(rules.seenHashes, fingerprint) {
		return empty, fail(ErrReplayedRequest)
	}
	return VerifiedRequest[C]{Claims: claims, JKT: jkt, Fingerprint: fingerprint}, nil
}

func checkEpoch(activation *ActivationState, epoch, iat int64, takeover bool) error {
	if activation == nil {
		return nil
	}
	if !isCounter(activation.Epoch) || !isCounter(activation.LastIat) {
		return fail(ErrInvalidConfig)
	}
	isNewer := epoch > activation.Epoch && iat > activation.LastIat
	if takeover && !isNewer || !takeover && epoch != activation.Epoch {
		return fail(ErrEpochConflict)
	}
	return nil
}

func withoutMode[C any](C) Mode {
	return ""
}

func VerifyActivationRequest(token string, options ActivationRequestOptions) (VerifiedRequest[ActivationRequestClaims], error) {
	lifetime, err := channelLifetime(options.Channel)
	if err != nil {
		return VerifiedRequest[ActivationRequestClaims]{}, err
	}
	rules := requestRules{typ: TypActivationRequest, product: options.Product, now: options.Now, seenHashes: options.SeenHashes, checkReplay: true, lifetime: lifetime, mode: options.Mode, checkMode: options.Mode != ""}
	verified, err := verifyRequest(token, rules, readActivationRequest, func(c ActivationRequestClaims) Mode { return c.Mod })
	if err != nil {
		return verified, err
	}
	return verified, checkEpoch(options.Activation, verified.Claims.Epoch, verified.Claims.Iat, verified.Claims.Takeover)
}

func VerifyRefreshRequest(token string, options RefreshRequestOptions) (VerifiedRequest[RefreshRequestClaims], error) {
	lifetime, err := channelLifetime(options.Channel)
	if err != nil {
		return VerifiedRequest[RefreshRequestClaims]{}, err
	}
	rules := requestRules{typ: TypRefreshRequest, product: options.Product, now: options.Now, seenHashes: options.SeenHashes, checkReplay: true, lifetime: lifetime}
	verified, err := verifyRequest(token, rules, readRefreshRequest, withoutMode)
	if err != nil {
		return verified, err
	}
	return verified, checkEpoch(options.Activation, verified.Claims.Epoch, verified.Claims.Iat, verified.Claims.Takeover)
}

func VerifyDeactivationRequest(token string, options DeactivationRequestOptions) (VerifiedRequest[DeactivationRequestClaims], error) {
	lifetime, err := channelLifetime(options.Channel)
	if err != nil {
		return VerifiedRequest[DeactivationRequestClaims]{}, err
	}
	rules := requestRules{typ: TypDeactivationRequest, product: options.Product, now: options.Now, seenHashes: options.SeenHashes, checkReplay: true, lifetime: lifetime}
	return verifyRequest(token, rules, readDeactivationRequest, withoutMode)
}

func VerifyTrialRequest(token string, options TrialRequestOptions) (VerifiedRequest[TrialRequestClaims], error) {
	rules := requestRules{typ: TypTrialRequest, product: options.Product, now: options.Now, lifetime: trialRequestLifetime}
	return verifyRequest(token, rules, readTrialRequest, withoutMode)
}

func VerifyTrialClaim(token string, options TrialClaimOptions) (VerifiedRequest[TrialClaimRequestClaims], error) {
	rules := requestRules{typ: TypTrialClaim, product: options.Product, now: options.Now, seenHashes: options.SeenHashes, checkReplay: true, lifetime: networkRequestLifetime}
	return verifyRequest(token, rules, readTrialClaim, withoutMode)
}

func VerifyIssuerRequest(token string, options IssuerRequestOptions) (VerifiedRequest[IssuerRequestClaims], error) {
	rules := requestRules{typ: TypIssuerRequest, product: options.Product, now: options.Now, seenHashes: options.SeenHashes, checkReplay: true, lifetime: issuerRequestLifetime, mode: options.Mode, checkMode: options.Mode != ""}
	return verifyRequest(token, rules, readIssuerRequest, func(c IssuerRequestClaims) Mode { return c.Mod })
}

type CreateRequestInput struct {
	Key     *SeedKey
	Product string
	Now     int64
	Nonce   string
}

type CreatedRequest struct {
	Token       string
	Nonce       string
	Fingerprint string
}

type LicenseCredential struct {
	LicenseKey     string
	LicenseKeyHash string
	ActivationCode string
}

type CreateActivationRequestInput struct {
	CreateRequestInput
	Mode       Mode
	Credential LicenseCredential
	Epoch      int64
	Takeover   bool
	Hostname   string
	InstanceReport
}

type CreateRefreshRequestInput struct {
	CreateRequestInput
	Sub      string
	Epoch    int64
	Takeover bool
	InstanceReport
}

type CreateDeactivationRequestInput struct {
	CreateRequestInput
	Sub   string
	Epoch int64
}

type CreateTrialRequestInput struct {
	CreateRequestInput
	Epoch     int64
	ReturnURL string
	Email     string
	Version   string
}

type CreateIssuerRequestInput struct {
	CreateRequestInput
	Mode Mode
	Sub  string
	Name string
	Want IssuerRequestWant
}

func newNonce(nonce string) (string, error) {
	if nonce == "" {
		random := make([]byte, nonceBytes)
		if _, err := rand.Read(random); err != nil {
			return "", err
		}
		nonce = encodeBase64url(random)
	}
	return readNonce(nonce)
}

func requestBase(input CreateRequestInput) (RequestClaims, error) {
	if input.Key == nil || !isCounter(input.Now) {
		return RequestClaims{}, fail(ErrMalformed)
	}
	jwk, err := PublicKeyToJWK(input.Key.PublicKeyBytes())
	if err != nil {
		return RequestClaims{}, err
	}
	nonce, err := newNonce(input.Nonce)
	if err != nil {
		return RequestClaims{}, err
	}
	return RequestClaims{JWK: jwk, Aud: input.Product, Nonce: nonce, Iat: input.Now}, nil
}

func createRequest[C requestCommon](typ string, input CreateRequestInput, claims C, read func(*jsonObject) (C, error)) (CreatedRequest, error) {
	publicKey := input.Key.PublicKeyBytes()
	kid, err := Thumbprint(publicKey)
	if err != nil {
		return CreatedRequest{}, err
	}
	var signed C
	token, err := signAndReread(typ, kid, claims, input.Key, func(payload *jsonObject) error {
		signed, err = read(payload)
		return err
	})
	if err != nil {
		return CreatedRequest{}, err
	}
	jws, err := parseCompactJWS(token, typ)
	if err != nil {
		return CreatedRequest{}, err
	}
	if err := jws.verify(publicKey); err != nil {
		return CreatedRequest{}, err
	}
	return CreatedRequest{Token: token, Nonce: signed.common().Nonce, Fingerprint: RequestFingerprint(token)}, nil
}

func CreateActivationRequest(input CreateActivationRequestInput) (CreatedRequest, error) {
	base, err := requestBase(input.CreateRequestInput)
	if err != nil {
		return CreatedRequest{}, err
	}
	claims := ActivationRequestClaims{RequestClaims: base, Mod: input.Mode, Epoch: input.Epoch, Takeover: input.Takeover, Hostname: input.Hostname, InstanceReport: input.InstanceReport}
	switch {
	case input.Credential.LicenseKey != "":
		claims.Lkh, err = LicenseKeyHash(input.Credential.LicenseKey)
	case input.Credential.LicenseKeyHash != "":
		claims.Lkh = input.Credential.LicenseKeyHash
	default:
		claims.Alc, err = ActivationCodeHash(input.Credential.ActivationCode)
	}
	if err != nil {
		return CreatedRequest{}, err
	}
	return createRequest(TypActivationRequest, input.CreateRequestInput, claims, readActivationRequest)
}

func CreateRefreshRequest(input CreateRefreshRequestInput) (CreatedRequest, error) {
	base, err := requestBase(input.CreateRequestInput)
	if err != nil {
		return CreatedRequest{}, err
	}
	claims := RefreshRequestClaims{RequestClaims: base, Sub: input.Sub, Epoch: input.Epoch, Takeover: input.Takeover, InstanceReport: input.InstanceReport}
	return createRequest(TypRefreshRequest, input.CreateRequestInput, claims, readRefreshRequest)
}

func CreateDeactivationRequest(input CreateDeactivationRequestInput) (CreatedRequest, error) {
	base, err := requestBase(input.CreateRequestInput)
	if err != nil {
		return CreatedRequest{}, err
	}
	claims := DeactivationRequestClaims{RequestClaims: base, Sub: input.Sub, Epoch: input.Epoch}
	return createRequest(TypDeactivationRequest, input.CreateRequestInput, claims, readDeactivationRequest)
}

func CreateTrialRequest(input CreateTrialRequestInput) (CreatedRequest, error) {
	base, err := requestBase(input.CreateRequestInput)
	if err != nil {
		return CreatedRequest{}, err
	}
	claims := TrialRequestClaims{RequestClaims: base, Epoch: input.Epoch, ReturnURL: input.ReturnURL, Email: input.Email, Version: input.Version}
	return createRequest(TypTrialRequest, input.CreateRequestInput, claims, readTrialRequest)
}

func CreateTrialClaim(input CreateRequestInput) (CreatedRequest, error) {
	if input.Nonce == "" {
		return CreatedRequest{}, fail(ErrMalformed)
	}
	base, err := requestBase(input)
	if err != nil {
		return CreatedRequest{}, err
	}
	return createRequest(TypTrialClaim, input, TrialClaimRequestClaims{RequestClaims: base}, readTrialClaim)
}

func CreateIssuerRequest(input CreateIssuerRequestInput) (CreatedRequest, error) {
	base, err := requestBase(input.CreateRequestInput)
	if err != nil {
		return CreatedRequest{}, err
	}
	want := input.Want
	want.Cap, want.Features, want.Limits = nonNil(want.Cap), nonNil(want.Features), nonNilMap(want.Limits)
	claims := IssuerRequestClaims{RequestClaims: base, Mod: input.Mode, Sub: input.Sub, Name: input.Name, Want: want}
	return createRequest(TypIssuerRequest, input.CreateRequestInput, claims, readIssuerRequest)
}
