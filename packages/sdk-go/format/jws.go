package format

import (
	"bytes"
	"crypto/ed25519"
	"encoding/json"
	"strings"
)

const jwsAlg = "EdDSA"

type compactJWS struct {
	kid          string
	payload      *jsonObject
	signingInput string
	signature    []byte
}

func parseCompactJWS(token string, typ string) (compactJWS, error) {
	if len(token) > limitJWSBytes {
		return compactJWS{}, fail(ErrTooLarge)
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return compactJWS{}, fail(ErrMalformed)
	}
	headerBytes, err := decodeBase64url(parts[0])
	if err != nil {
		return compactJWS{}, err
	}
	header, err := parseJSONObject(headerBytes)
	if err != nil {
		return compactJWS{}, err
	}
	if header.has("crit") {
		return compactJWS{}, fail(ErrCritPresent)
	}
	if alg, ok := header.get("alg"); ok && alg != jwsAlg {
		return compactJWS{}, fail(ErrUnsupportedAlg)
	}
	if headerTyp, ok := header.claim("typ").(string); ok && headerTyp != typ {
		return compactJWS{}, fail(ErrTypMismatch)
	}
	kid, isKid := header.claim("kid").(string)
	if len(header.names) != 3 || header.claim("alg") != jwsAlg || header.claim("typ") != typ || !isKid || !isID(kid) {
		return compactJWS{}, fail(ErrMalformed)
	}
	payloadBytes, err := decodeBase64url(parts[1])
	if err != nil {
		return compactJWS{}, err
	}
	payload, err := parseJSONObject(payloadBytes)
	if err != nil {
		return compactJWS{}, err
	}
	signature, err := decodeBase64url(parts[2])
	if err != nil {
		return compactJWS{}, err
	}
	if len(signature) != ed25519SignatureBytes {
		return compactJWS{}, fail(ErrMalformed)
	}
	return compactJWS{kid: kid, payload: payload, signingInput: parts[0] + "." + parts[1], signature: signature}, nil
}

func (j compactJWS) verify(publicKey []byte) bool {
	return verifyEd25519(publicKey, j.signature, []byte(j.signingInput))
}

func marshalJSON(value any) ([]byte, error) {
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		return nil, fail(ErrMalformed)
	}
	return bytes.TrimSuffix(buffer.Bytes(), []byte("\n")), nil
}

func signAndReread(typ, kid string, payload any, privateKey ed25519.PrivateKey, reread func(*jsonObject) error) (string, error) {
	token, err := signCompactJWS(typ, kid, payload, privateKey)
	if err != nil {
		return "", err
	}
	jws, err := parseCompactJWS(token, typ)
	if err != nil {
		return "", err
	}
	if err := reread(jws.payload); err != nil {
		return "", err
	}
	if !jws.verify(privateKey.Public().(ed25519.PublicKey)) {
		return "", fail(ErrBadSignature)
	}
	return token, nil
}

func signCompactJWS(typ, kid string, payload any, privateKey ed25519.PrivateKey) (string, error) {
	if !isID(kid) || len(privateKey) != ed25519.PrivateKeySize {
		return "", fail(ErrMalformed)
	}
	header, err := marshalJSON(struct {
		Alg string `json:"alg"`
		Typ string `json:"typ"`
		Kid string `json:"kid"`
	}{jwsAlg, typ, kid})
	if err != nil {
		return "", err
	}
	body, err := marshalJSON(payload)
	if err != nil {
		return "", err
	}
	signingInput := encodeBase64url(header) + "." + encodeBase64url(body)
	token := signingInput + "." + encodeBase64url(ed25519.Sign(privateKey, []byte(signingInput)))
	if len(token) > limitJWSBytes {
		return "", fail(ErrTooLarge)
	}
	return token, nil
}
