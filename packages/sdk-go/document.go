package marquekey

import (
	"slices"

	"marquekey.com/go/format"
)

const clockToleranceSeconds = 300

type accepted struct {
	claims        format.LicenseClaims
	issuer        format.CertificateClaims
	issuerSub     string
	graceUntil    int64
	issuerRevoked bool
	memory        format.State
	features      []string
	limits        map[string]int64
}

type verified struct {
	accepted
	isExpired bool
	state     format.State
	warnings  []format.Warning
}

type verifyInput struct {
	state     format.State
	now       int64
	installed bool
	fromFile  bool
}

func verifyDocument(bundle string, s *settings, instance string, input verifyInput) (*verified, error) {
	result, err := format.VerifyBundle(bundle, format.BundleOptions{
		Product:        s.product,
		Roots:          s.roots,
		DevRoot:        s.devRoot,
		Instance:       instance,
		RevokedIssuers: s.revokedIssuers,
		Now:            input.now,
		State:          input.state,
		Installed:      input.installed,
		FromFile:       input.fromFile,
	})
	if err != nil {
		return nil, documentFailure(err)
	}
	certificate, license := result.Certificate, result.License
	document := &verified{
		accepted: accepted{
			claims:        license,
			issuer:        certificate,
			issuerSub:     certificate.Sub,
			graceUntil:    result.GraceUntil,
			issuerRevoked: result.Status == format.StatusExpired && result.Reason == format.ReasonIssuerRevoked,
			memory:        result.State,
			features:      slices.Clone(result.Features),
			limits:        result.Limits,
		},
		isExpired: result.Status == format.StatusExpired,
		state:     result.State,
		warnings:  result.Warnings,
	}
	stored, isKnown := input.state.MaxIatBySub[license.Sub]
	if input.installed && !document.issuerRevoked && isKnown && license.Iat < stored {
		return nil, documentFailure(&format.Error{Code: format.ErrStaleDocument})
	}
	return document, nil
}

func stateAt(document *accepted, now int64) (State, ErrorCode) {
	dated := format.DatedDocument{Iat: document.claims.Iat, Exp: document.claims.Exp, Grace: document.claims.Grace}
	status := format.EvaluateDocumentState(dated, document.issuer, document.issuerRevoked, document.memory, now)
	switch status.Status {
	case format.StatusValid:
		return StateValid, ""
	case format.StatusGrace:
		return StateGrace, ""
	}
	return StateExpired, expiredToSDK[status.Reason]
}
