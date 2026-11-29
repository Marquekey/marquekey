package format

import (
	"bytes"
	"compress/flate"
	"io"
	"strings"
	"unicode/utf16"
)

const base45Alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:"

func encodeBase45(data []byte) string {
	var out strings.Builder
	for start := 0; start < len(data); start += 2 {
		value, digits := int(data[start]), 2
		if start+1 < len(data) {
			value, digits = int(data[start])*256+int(data[start+1]), 3
		}
		for range digits {
			out.WriteByte(base45Alphabet[value%45])
			value /= 45
		}
	}
	return out.String()
}

func decodeBase45(text string) ([]byte, error) {
	if len(text)%3 == 1 {
		return nil, fail(ErrMalformed)
	}
	out := make([]byte, 0, len(text)/3*2+1)
	for start := 0; start < len(text); start += 3 {
		chunk := text[start:min(start+3, len(text))]
		value := 0
		for i := len(chunk) - 1; i >= 0; i-- {
			digit := strings.IndexByte(base45Alphabet, chunk[i])
			if digit < 0 {
				return nil, fail(ErrMalformed)
			}
			value = value*45 + digit
		}
		if len(chunk) == 2 {
			if value > 0xff {
				return nil, fail(ErrMalformed)
			}
			out = append(out, byte(value))
			continue
		}
		if value > 0xffff {
			return nil, fail(ErrMalformed)
		}
		out = append(out, byte(value>>8), byte(value))
	}
	return out, nil
}

func inflateRaw(compressed []byte) ([]byte, error) {
	source := bytes.NewReader(compressed)
	reader := flate.NewReader(source)
	defer reader.Close()
	out, err := io.ReadAll(io.LimitReader(reader, limitQRInflateCeiling+1))
	if err != nil {
		return nil, fail(ErrMalformed)
	}
	if len(out) > limitQRInflateCeiling {
		return nil, fail(ErrTooLarge)
	}
	if source.Len() != 0 {
		return nil, fail(ErrMalformed)
	}
	if len(out) > limitQRDecompressedBytes {
		return nil, fail(ErrTooLarge)
	}
	return out, nil
}

func DecodeRequestQR(text string) (string, error) {
	if !strings.HasPrefix(text, qrPrefix) {
		return "", fail(ErrUnsupportedVersion)
	}
	if len(text) > qrTextMaxLength*3 || len(utf16.Encode([]rune(text))) > qrTextMaxLength {
		return "", fail(ErrTooLarge)
	}
	compressed, err := decodeBase45(text[len(qrPrefix):])
	if err != nil {
		return "", err
	}
	inflated, err := inflateRaw(compressed)
	if err != nil {
		return "", err
	}
	token := string(inflated)
	if !jwsTextPattern.MatchString(token) {
		return "", fail(ErrMalformed)
	}
	return token, nil
}

func encodeRequestQR(token string) (string, error) {
	if !jwsTextPattern.MatchString(token) {
		return "", fail(ErrMalformed)
	}
	var compressed bytes.Buffer
	writer, err := flate.NewWriter(&compressed, flate.BestCompression)
	if err != nil {
		return "", err
	}
	if _, err := writer.Write([]byte(token)); err != nil {
		return "", err
	}
	if err := writer.Close(); err != nil {
		return "", err
	}
	if compressed.Len() > limitQRCompressedBytes {
		return "", fail(ErrTooLarge)
	}
	return qrPrefix + encodeBase45(compressed.Bytes()), nil
}

type CreatedQRRequest struct {
	CreatedRequest
	QR string
}

func CreateActivationQR(input CreateActivationRequestInput) (CreatedQRRequest, error) {
	input.Hostname, input.InstanceReport = "", InstanceReport{}
	created, err := CreateActivationRequest(input)
	if err != nil {
		return CreatedQRRequest{}, err
	}
	qr, err := encodeRequestQR(created.Token)
	return CreatedQRRequest{CreatedRequest: created, QR: qr}, err
}

func CreateRefreshQR(input CreateRefreshRequestInput) (CreatedQRRequest, error) {
	input.InstanceReport = InstanceReport{}
	created, err := CreateRefreshRequest(input)
	if err != nil {
		return CreatedQRRequest{}, err
	}
	qr, err := encodeRequestQR(created.Token)
	return CreatedQRRequest{CreatedRequest: created, QR: qr}, err
}
