package format

import (
	"crypto/ed25519"
	"slices"
)

type RevokedIssuer struct {
	Kid string `json:"kid"`
	At  int64  `json:"at"`
}

type RevocationClaims struct {
	Iss     string          `json:"iss"`
	Aud     string          `json:"aud"`
	Mod     Mode            `json:"mod"`
	Iat     int64           `json:"iat"`
	Seq     int64           `json:"seq"`
	Revoked []RevokedIssuer `json:"revoked"`
}

func readRevokedIssuer(value any) (RevokedIssuer, error) {
	entry, err := readObject(value)
	if err != nil {
		return RevokedIssuer{}, err
	}
	kid, err := readString(entry.claim("kid"), limitRevokedKidBytes)
	if err != nil {
		return RevokedIssuer{}, err
	}
	if !isIssuerID(kid) {
		return RevokedIssuer{}, fail(ErrMalformed)
	}
	at, err := readInteger(entry.claim("at"))
	if err != nil {
		return RevokedIssuer{}, err
	}
	return RevokedIssuer{Kid: kid, At: at}, nil
}

func verifyRevocation(token string, product string, roots []trustedRoot) (RevocationClaims, error) {
	jws, err := parseCompactJWS(token, TypRevocation)
	if err != nil {
		return RevocationClaims{}, err
	}
	index := slices.IndexFunc(roots, func(root trustedRoot) bool { return root.kid == jws.kid })
	if index < 0 {
		return RevocationClaims{}, fail(ErrUnknownRoot)
	}
	root := roots[index]
	if !jws.verify(root.publicKey) {
		return RevocationClaims{}, fail(ErrBadSignature)
	}
	return readRevocationClaims(jws.payload, &root, product)
}

func readRevocationClaims(payload *jsonObject, root *trustedRoot, product string) (RevocationClaims, error) {
	iss, err := readThumbprint(payload.claim("iss"))
	if err != nil {
		return RevocationClaims{}, err
	}
	if root != nil && iss != root.kid {
		return RevocationClaims{}, fail(ErrMalformed)
	}
	aud, err := readID(payload.claim("aud"))
	if err != nil {
		return RevocationClaims{}, err
	}
	if root != nil && aud != product {
		return RevocationClaims{}, fail(ErrWrongAudience)
	}
	mod, err := readMode(payload.claim("mod"))
	if err != nil {
		return RevocationClaims{}, err
	}
	if root != nil && mod != root.mode {
		return RevocationClaims{}, fail(ErrModeMismatch)
	}
	claims := RevocationClaims{Iss: iss, Aud: aud, Mod: mod}
	if claims.Iat, err = readInteger(payload.claim("iat")); err != nil {
		return RevocationClaims{}, err
	}
	if claims.Seq, err = readInteger(payload.claim("seq")); err != nil {
		return RevocationClaims{}, err
	}
	entries, ok := payload.claim("revoked").([]any)
	if !ok {
		return RevocationClaims{}, fail(ErrMalformed)
	}
	if len(entries) > limitRevocationEntries {
		return RevocationClaims{}, fail(ErrTooLarge)
	}
	claims.Revoked = make([]RevokedIssuer, 0, len(entries))
	for _, entry := range entries {
		revoked, err := readRevokedIssuer(entry)
		if err != nil {
			return RevocationClaims{}, err
		}
		claims.Revoked = append(claims.Revoked, revoked)
	}
	return claims, nil
}

func SignRevocation(claims RevocationClaims, rootPrivateKey ed25519.PrivateKey) (string, error) {
	claims.Revoked = nonNil(claims.Revoked)
	return signAndReread(TypRevocation, claims.Iss, claims, rootPrivateKey, func(payload *jsonObject) error {
		_, err := readRevocationClaims(payload, nil, "")
		return err
	})
}
