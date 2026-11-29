package format

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

var _ func(string, BundleOptions) (*LicenseVerification, error) = VerifyBundle

var _ error = (*Error)(nil)

func asStrings[T ~string](values []T) []string {
	out := make([]string, len(values))
	for i, value := range values {
		out[i] = string(value)
	}
	return out
}

func TestVerifierCodesAreTheSameAsTheTypeScriptVerifier(t *testing.T) {
	source, err := os.ReadFile(filepath.Join("..", "testdata", "codes.json"))
	if err != nil {
		t.Fatalf("read testdata/codes.json (bun tools/export-go-codes.ts): %v", err)
	}
	var codes struct {
		VerifierErrors   []string `json:"verifierErrors"`
		VerifierWarnings []string `json:"verifierWarnings"`
		ExpiredReasons   []string `json:"expiredReasons"`
		RequestErrors    []string `json:"requestErrors"`
	}
	if err := json.Unmarshal(source, &codes); err != nil {
		t.Fatalf("decode testdata/codes.json: %v", err)
	}
	cases := map[string][2][]string{
		"verifierErrors":   {asStrings(verifierErrors), codes.VerifierErrors},
		"verifierWarnings": {asStrings(verifierWarnings), codes.VerifierWarnings},
		"expiredReasons":   {asStrings(expiredReasons), codes.ExpiredReasons},
		"requestErrors":    {asStrings(requestErrors), codes.RequestErrors},
	}
	for name, pair := range cases {
		if !slices.Equal(pair[0], pair[1]) {
			t.Errorf("%s: Go has %v, TypeScript has %v", name, pair[0], pair[1])
		}
	}
}
