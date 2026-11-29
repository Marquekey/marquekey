package format

import (
	"crypto/ed25519"
	"slices"
)

type CertificateClaims struct {
	Iss      string           `json:"iss"`
	Sub      string           `json:"sub"`
	Aud      string           `json:"aud"`
	Mod      Mode             `json:"mod"`
	Cnf      CertificateCnf   `json:"cnf"`
	Iat      int64            `json:"iat"`
	Nbf      int64            `json:"nbf"`
	Exp      int64            `json:"exp"`
	Grace    int64            `json:"grace"`
	Cap      []string         `json:"cap"`
	Features []string         `json:"features"`
	Limits   map[string]int64 `json:"limits"`
	Mdl      int64            `json:"mdl"`
	Mac      int64            `json:"mac"`
	Name     string           `json:"name,omitempty"`
}

type CertificateCnf struct {
	JWK JWK `json:"jwk"`
}

type verifiedCertificate struct {
	claims    CertificateClaims
	publicKey ed25519.PublicKey
	warnings  []Warning
}

type resolvedConfig struct {
	product  string
	mode     Mode
	roots    []trustedRoot
	instance string
}

func verifyCertificate(token string, config resolvedConfig, capability string, now int64, installed bool) (verifiedCertificate, error) {
	jws, err := parseCompactJWS(token, TypIssuer)
	if err != nil {
		return verifiedCertificate{}, err
	}
	payload := jws.payload
	index := slices.IndexFunc(config.roots, func(root trustedRoot) bool { return root.kid == jws.kid })
	if index < 0 {
		claimed, _ := payload.claim("mod").(string)
		if (claimed == string(ModeTest) || claimed == string(ModeLive)) && claimed != string(config.mode) {
			return verifiedCertificate{}, fail(ErrModeMismatch)
		}
		return verifiedCertificate{}, fail(ErrUnknownRoot)
	}
	root := config.roots[index]
	if !jws.verify(root.publicKey) {
		return verifiedCertificate{}, fail(ErrBadSignature)
	}
	claims, publicKey, err := readCertificateClaims(payload, &certificateExpectation{root: root, product: config.product, capability: capability})
	if err != nil {
		return verifiedCertificate{}, err
	}
	if !installed && now < claims.Nbf-clockToleranceSeconds {
		return verifiedCertificate{}, fail(ErrNotYetValid)
	}
	var warnings []Warning
	if isFutureIat(claims.Iat, now) {
		warnings = append(warnings, WarningClockSkew)
	}
	return verifiedCertificate{claims: claims, publicKey: publicKey, warnings: warnings}, nil
}

type certificateExpectation struct {
	root       trustedRoot
	product    string
	capability string
}

func readCertificateClaims(payload *jsonObject, expect *certificateExpectation) (CertificateClaims, ed25519.PublicKey, error) {
	var claims CertificateClaims
	iss, err := readThumbprint(payload.claim("iss"))
	if err != nil {
		return claims, nil, err
	}
	if expect != nil && iss != expect.root.kid {
		return claims, nil, fail(ErrMalformed)
	}
	aud, err := readID(payload.claim("aud"))
	if err != nil {
		return claims, nil, err
	}
	if expect != nil && aud != expect.product {
		return claims, nil, fail(ErrWrongAudience)
	}
	mod, err := readMode(payload.claim("mod"))
	if err != nil {
		return claims, nil, err
	}
	if expect != nil && mod != expect.root.mode {
		return claims, nil, fail(ErrModeMismatch)
	}
	claims = CertificateClaims{Iss: iss, Aud: aud, Mod: mod}
	if claims.Sub, err = readIssuerID(payload.claim("sub")); err != nil {
		return claims, nil, err
	}
	cnf, err := readObject(payload.claim("cnf"))
	if err != nil {
		return claims, nil, err
	}
	if claims.Cnf.JWK, _, err = jwkFromClaim(cnf.claim("jwk")); err != nil {
		return claims, nil, err
	}
	if claims.Iat, claims.Nbf, claims.Exp, err = readDates(payload); err != nil {
		return claims, nil, err
	}
	if claims.Grace, err = readInteger(payload.claim("grace")); err != nil {
		return claims, nil, err
	}
	if claims.Mdl, err = readInteger(payload.claim("mdl")); err != nil {
		return claims, nil, err
	}
	if claims.Mac, err = readInteger(payload.claim("mac")); err != nil {
		return claims, nil, err
	}
	if claims.Cap, err = readUniqueList(payload.claim("cap"), limitCapabilities, readFeature); err != nil {
		return claims, nil, err
	}
	if name, ok := payload.get("name"); ok {
		if claims.Name, err = readString(name, limitNameBytes); err != nil {
			return claims, nil, err
		}
	}
	if expect != nil && !slices.Contains(claims.Cap, expect.capability) {
		return claims, nil, fail(ErrIssuerCapabilityMissing)
	}
	if claims.Features, err = readCeilingFeatures(payload.claim("features")); err != nil {
		return claims, nil, err
	}
	if claims.Limits, err = readLimits(payload.claim("limits")); err != nil {
		return claims, nil, err
	}
	publicKey, err := claims.Cnf.JWK.PublicKey()
	return claims, publicKey, err
}

func SignCertificate(claims CertificateClaims, rootPrivateKey ed25519.PrivateKey) (string, error) {
	claims.Cap = nonNil(claims.Cap)
	claims.Features = nonNil(claims.Features)
	claims.Limits = nonNilMap(claims.Limits)
	return signAndReread(TypIssuer, claims.Iss, claims, rootPrivateKey, func(payload *jsonObject) error {
		_, _, err := readCertificateClaims(payload, nil)
		return err
	})
}

func nonNil[T any](values []T) []T {
	if values == nil {
		return []T{}
	}
	return values
}

func nonNilMap[T any](values map[string]T) map[string]T {
	if values == nil {
		return map[string]T{}
	}
	return values
}
