package format

import "encoding/base64"

func encodeBase64url(data []byte) string {
	return base64.RawURLEncoding.EncodeToString(data)
}

func decodeBase64url(text string) ([]byte, error) {
	if len(text)%4 == 1 {
		return nil, fail(ErrMalformed)
	}
	for i := 0; i < len(text); i++ {
		c := text[i]
		isAlphabet := c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-' || c == '_'
		if !isAlphabet {
			return nil, fail(ErrMalformed)
		}
	}
	data, err := base64.RawURLEncoding.Strict().DecodeString(text)
	if err != nil {
		return nil, fail(ErrMalformed)
	}
	return data, nil
}
