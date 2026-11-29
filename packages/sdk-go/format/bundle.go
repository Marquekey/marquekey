package format

import (
	"errors"
	"strings"
)

type BundleParts struct {
	LeafTyp     string
	Certificate string
	Leaf        string
	Revocation  string
}

func trimBundle(text string) string {
	return strings.Trim(text, " \t\r\n")
}

func splitBundle(text string) ([]string, error) {
	trimmed := trimBundle(text)
	if len(trimmed) > limitBundleBytes {
		return nil, fail(ErrTooLarge)
	}
	prefix, _, _ := strings.Cut(trimmed, bundleSeparator)
	if prefix == "" {
		return nil, fail(ErrMalformed)
	}
	if prefix != bundlePrefix {
		return nil, fail(ErrUnsupportedVersion)
	}
	if !bundleTextPattern.MatchString(trimmed) {
		return nil, fail(ErrMalformed)
	}
	parts := strings.Split(trimmed, bundleSeparator)[1:]
	if len(parts) < 2 || len(parts) > 3 {
		return nil, fail(ErrMalformed)
	}
	for _, part := range parts {
		if part == "" {
			return nil, fail(ErrMalformed)
		}
	}
	return parts, nil
}

func checkPositions(parts BundleParts, ignoreBrokenRevocation bool) error {
	if _, err := parseCompactJWS(parts.Certificate, TypIssuer); err != nil {
		return err
	}
	if _, err := parseCompactJWS(parts.Leaf, parts.LeafTyp); err != nil {
		return err
	}
	if parts.Revocation == "" {
		return nil
	}
	_, err := parseCompactJWS(parts.Revocation, TypRevocation)
	var formatErr *Error
	if err == nil || ignoreBrokenRevocation && errors.As(err, &formatErr) && formatErr.Code != ErrTypMismatch {
		return nil
	}
	return err
}

func parseBundle(text string, leafTyp string) (BundleParts, error) {
	parts, err := splitBundle(text)
	if err != nil {
		return BundleParts{}, err
	}
	bundle := BundleParts{LeafTyp: leafTyp, Certificate: parts[0], Leaf: parts[1]}
	if len(parts) == 3 {
		bundle.Revocation = parts[2]
	}
	if err := checkPositions(bundle, true); err != nil {
		return BundleParts{}, err
	}
	return bundle, nil
}

func FormatBundle(parts BundleParts) (string, error) {
	if !isBundleLeafTyp(parts.LeafTyp) {
		return "", fail(ErrMalformed)
	}
	if err := checkPositions(parts, false); err != nil {
		return "", err
	}
	pieces := []string{bundlePrefix, parts.Certificate, parts.Leaf}
	if parts.Revocation != "" {
		pieces = append(pieces, parts.Revocation)
	}
	text := strings.Join(pieces, bundleSeparator)
	if len(text) > limitBundleBytes {
		return "", fail(ErrTooLarge)
	}
	return text, nil
}

func isBundleLeafTyp(typ string) bool {
	return typ == TypLicense || typ == TypArtifactManifest || typ == TypBrand || typ == TypEmissionReport
}
