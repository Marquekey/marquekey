package format

import (
	"crypto/ed25519"
	"encoding/json"
	"slices"
)

type LicenseClaims struct {
	Iss      string           `json:"iss"`
	Aud      string           `json:"aud"`
	Sub      string           `json:"sub"`
	Jti      string           `json:"jti"`
	Mod      Mode             `json:"mod"`
	Cnf      LicenseCnf       `json:"cnf"`
	Iat      int64            `json:"iat"`
	Nbf      int64            `json:"nbf"`
	Exp      int64            `json:"exp"`
	Grace    int64            `json:"grace"`
	Cte      *int64           `json:"cte,omitempty"`
	Plan     string           `json:"plan"`
	Cus      string           `json:"cus"`
	CusName  string           `json:"cus_name,omitempty"`
	Features []string         `json:"features"`
	Limits   map[string]int64 `json:"limits"`
	Term     *Term            `json:"term,omitempty"`
	Src      string           `json:"src"`
	Meta     json.RawMessage  `json:"meta,omitempty"`
	Msv      int64            `json:"msv,omitempty"`
	Req      string           `json:"req,omitempty"`
}

type LicenseCnf struct {
	Jkt string `json:"jkt"`
}

func (t Term) MarshalJSON() ([]byte, error) {
	if t.Interval == "" {
		return marshalJSON(struct {
			Kind string `json:"kind"`
		}{t.Kind})
	}
	return marshalJSON(struct {
		Kind     string `json:"kind"`
		Interval string `json:"interval"`
	}{t.Kind, t.Interval})
}

func readTerm(value any) (Term, error) {
	object, err := readObject(value)
	if err != nil {
		return Term{}, err
	}
	kind, ok := object.claim("kind").(string)
	if !ok {
		return Term{}, fail(ErrMalformed)
	}
	rawInterval, hasInterval := object.get("interval")
	interval, isText := rawInterval.(string)
	if hasInterval && !isText {
		return Term{}, fail(ErrMalformed)
	}
	return termOf(kind, interval, hasInterval), nil
}

type licenseRead struct {
	claims LicenseClaims
	meta   *jsonObject
}

func readLicenseClaims(payload *jsonObject, common leafCommon) (licenseRead, error) {
	claims := LicenseClaims{Iss: common.iss, Aud: common.aud, Mod: common.mod, Term: &Term{Kind: TermFixed}}
	var err error
	if claims.Sub, err = readID(payload.claim("sub")); err != nil {
		return licenseRead{}, err
	}
	if claims.Jti, err = readID(payload.claim("jti")); err != nil {
		return licenseRead{}, err
	}
	cnf, err := readObject(payload.claim("cnf"))
	if err != nil {
		return licenseRead{}, err
	}
	if claims.Cnf.Jkt, err = readThumbprint(cnf.claim("jkt")); err != nil {
		return licenseRead{}, err
	}
	if claims.Iat, claims.Nbf, claims.Exp, err = readDates(payload); err != nil {
		return licenseRead{}, err
	}
	if claims.Grace, err = readInteger(payload.claim("grace")); err != nil {
		return licenseRead{}, err
	}
	if claims.Plan, err = readID(payload.claim("plan")); err != nil {
		return licenseRead{}, err
	}
	if claims.Cus, err = readID(payload.claim("cus")); err != nil {
		return licenseRead{}, err
	}
	if claims.Features, err = readUniqueList(payload.claim("features"), limitFeatures, readFeature); err != nil {
		return licenseRead{}, err
	}
	if claims.Limits, err = readLimits(payload.claim("limits")); err != nil {
		return licenseRead{}, err
	}
	src, ok := payload.claim("src").(string)
	if !ok {
		return licenseRead{}, fail(ErrMalformed)
	}
	claims.Src = src
	return readLicenseOptionals(payload, claims)
}

func readLicenseOptionals(payload *jsonObject, claims LicenseClaims) (licenseRead, error) {
	result := licenseRead{claims: claims}
	if value, ok := payload.get("term"); ok {
		term, err := readTerm(value)
		if err != nil {
			return licenseRead{}, err
		}
		result.claims.Term = &term
	}
	if value, ok := payload.get("cte"); ok {
		cte, err := readInteger(value)
		if err != nil {
			return licenseRead{}, err
		}
		result.claims.Cte = &cte
	}
	if value, ok := payload.get("cus_name"); ok {
		name, err := readString(value, limitNameBytes)
		if err != nil {
			return licenseRead{}, err
		}
		result.claims.CusName = name
	}
	if value, ok := payload.get("meta"); ok {
		meta, err := readObject(value)
		if err != nil {
			return licenseRead{}, err
		}
		result.meta = meta
		result.claims.Meta = json.RawMessage(meta.raw)
	}
	if value, ok := payload.get("msv"); ok {
		msv, err := readInteger(value)
		if err != nil {
			return licenseRead{}, err
		}
		if msv == 0 {
			return licenseRead{}, fail(ErrMalformed)
		}
		result.claims.Msv = msv
	}
	if value, ok := payload.get("req"); ok {
		req, err := readThumbprint(value)
		if err != nil {
			return licenseRead{}, err
		}
		result.claims.Req = req
	}
	if result.claims.Msv != 0 && result.meta == nil {
		return licenseRead{}, fail(ErrMalformed)
	}
	return result, nil
}

func isMetaTooLarge(meta *jsonObject) bool {
	return meta != nil && (len(meta.raw) > limitMetaBytes || metaDepth(meta) > limitMetaDepth)
}

func exceedsCeilings(claims LicenseClaims, issuer CertificateClaims) bool {
	if !slices.Contains(issuer.Features, anyFeature) {
		for _, feature := range claims.Features {
			if !slices.Contains(issuer.Features, feature) {
				return true
			}
		}
	}
	for key, ceiling := range issuer.Limits {
		value, ok := claims.Limits[key]
		if !ok || value > ceiling {
			return true
		}
	}
	return claims.Cte != nil && claims.Exp > *claims.Cte
}

func verifyLicense(token string, certificate verifiedCertificate, context leafContext) (LicenseClaims, []Warning, error) {
	payload, common, err := verifyLeafEnvelope(token, TypLicense, certificate, context.config)
	if err != nil {
		return LicenseClaims{}, nil, err
	}
	read, err := readLicenseClaims(payload, common)
	if err != nil {
		return LicenseClaims{}, nil, err
	}
	claims := read.claims
	if exceedsCeilings(claims, certificate.claims) {
		return LicenseClaims{}, nil, fail(ErrIssuerCeilingExceeded)
	}
	warnings, err := checkLeafDates(claims.Mod, claims.Iat, claims.Nbf, claims.Exp, certificate.claims, context.now, context.installed)
	if err != nil {
		return LicenseClaims{}, nil, err
	}
	if context.config.instance != "" && claims.Cnf.Jkt != context.config.instance {
		return LicenseClaims{}, nil, fail(ErrInstanceMismatch)
	}
	if context.fromFile && claims.Req != "" && !slices.Contains(context.recentReqs, claims.Req) {
		return LicenseClaims{}, nil, &Error{Code: ErrInstanceMismatch, Cause: CauseRequestMismatch}
	}
	if !isLicenseSource(claims.Src) {
		return LicenseClaims{}, nil, fail(ErrInvalidSrc)
	}
	if isMetaTooLarge(read.meta) {
		return LicenseClaims{}, nil, fail(ErrTooLarge)
	}
	return claims, warnings, nil
}

func SignLicense(claims LicenseClaims, issuerPrivateKey ed25519.PrivateKey) (string, error) {
	claims.Features = nonNil(claims.Features)
	claims.Limits = nonNilMap(claims.Limits)
	return signAndReread(TypLicense, claims.Iss, claims, issuerPrivateKey, func(payload *jsonObject) error {
		common, err := readLeafCommon(payload)
		if err != nil {
			return err
		}
		read, err := readLicenseClaims(payload, common)
		switch {
		case err != nil:
			return err
		case !isLicenseSource(read.claims.Src):
			return fail(ErrInvalidSrc)
		case isMetaTooLarge(read.meta):
			return fail(ErrTooLarge)
		}
		return nil
	})
}
