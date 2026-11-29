package format

type leafContext struct {
	config     resolvedConfig
	now        int64
	installed  bool
	fromFile   bool
	recentReqs []string
}

type leafCommon struct {
	iss string
	aud string
	mod Mode
}

func readLeafCommon(payload *jsonObject) (leafCommon, error) {
	iss, err := readID(payload.claim("iss"))
	if err != nil {
		return leafCommon{}, err
	}
	aud, err := readID(payload.claim("aud"))
	if err != nil {
		return leafCommon{}, err
	}
	mod, err := readMode(payload.claim("mod"))
	if err != nil {
		return leafCommon{}, err
	}
	return leafCommon{iss: iss, aud: aud, mod: mod}, nil
}

func verifyLeafEnvelope(token, typ string, certificate verifiedCertificate, config resolvedConfig) (*jsonObject, leafCommon, error) {
	issuer := certificate.claims
	jws, err := parseCompactJWS(token, typ)
	if err != nil {
		return nil, leafCommon{}, err
	}
	if !jws.verify(certificate.publicKey) {
		return nil, leafCommon{}, fail(ErrBadSignature)
	}
	payload := jws.payload
	iss, err := readID(payload.claim("iss"))
	if err != nil {
		return nil, leafCommon{}, err
	}
	if iss != jws.kid || iss != issuer.Sub {
		return nil, leafCommon{}, fail(ErrMalformed)
	}
	aud, err := readID(payload.claim("aud"))
	if err != nil {
		return nil, leafCommon{}, err
	}
	if aud != issuer.Aud || issuer.Aud != config.product {
		return nil, leafCommon{}, fail(ErrWrongAudience)
	}
	mod, err := readMode(payload.claim("mod"))
	if err != nil {
		return nil, leafCommon{}, err
	}
	if mod != issuer.Mod {
		return nil, leafCommon{}, fail(ErrModeMismatch)
	}
	return payload, leafCommon{iss: iss, aud: aud, mod: mod}, nil
}

func checkLeafDates(mod Mode, iat, nbf, exp int64, issuer CertificateClaims, now int64, installed bool) ([]Warning, error) {
	isDevTooLong := mod == ModeDev && exp-iat > devDocumentMaxLifetime
	if exp-iat > issuer.Mdl || exp > issuer.Exp || isDevTooLong {
		return nil, fail(ErrIssuerCeilingExceeded)
	}
	if !installed && now < nbf-clockToleranceSeconds {
		return nil, fail(ErrNotYetValid)
	}
	if isFutureIat(iat, now) {
		return []Warning{WarningClockSkew}, nil
	}
	return nil, nil
}
