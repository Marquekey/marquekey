package marquekey

import (
	"encoding/json"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"marquekey.com/go/format"
)

var vectorsDir = filepath.Join("..", "format", "vectors", "v1")

type bundleVector struct {
	ID    string `json:"id"`
	Build string `json:"build"`
	Input struct {
		Bundle         string   `json:"bundle"`
		Product        string   `json:"product"`
		Roots          []string `json:"roots"`
		Instance       string   `json:"instance"`
		DevRoot        string   `json:"devRoot"`
		Now            int64    `json:"now"`
		LeafTyp        string   `json:"leafTyp"`
		RevokedIssuers []string `json:"revokedIssuers"`
		Installed      bool     `json:"installed"`
		FromFile       bool     `json:"fromFile"`
		State          *struct {
			memory
			Revocations map[string]format.StoredRevocation `json:"revocations"`
		} `json:"state"`
	} `json:"input"`
	Expected struct {
		Result   string           `json:"result"`
		Code     string           `json:"code"`
		Cause    string           `json:"cause"`
		Reason   string           `json:"reason"`
		Features []string         `json:"features"`
		Limits   map[string]int64 `json:"limits"`
	} `json:"expected"`
}

type exportedCodes struct {
	VerifierToSDK map[string]string `json:"verifierToSdk"`
}

func readJSON(t *testing.T, path string, v any) {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, v); err != nil {
		t.Fatalf("%s: %v", path, err)
	}
}

func licenseVectors(t *testing.T) []bundleVector {
	var index struct {
		Vectors []struct {
			Kind string `json:"kind"`
			File string `json:"file"`
		} `json:"vectors"`
	}
	readJSON(t, filepath.Join(vectorsDir, "index.json"), &index)
	vectors := []bundleVector{}
	for _, entry := range index.Vectors {
		if entry.Kind != "bundle" {
			continue
		}
		data, err := os.ReadFile(filepath.Join(vectorsDir, entry.File))
		if err != nil {
			t.Fatal(err)
		}
		var vector bundleVector
		if json.Unmarshal(data, &vector) != nil {
			continue
		}
		if vector.Input.LeafTyp == format.TypLicense && (vector.Build == "dev-root") == devRootHonored {
			vectors = append(vectors, vector)
		}
	}
	return vectors
}

func (v bundleVector) settings() *settings {
	return &settings{product: v.Input.Product, roots: v.Input.Roots, devRoot: v.Input.DevRoot, revokedIssuers: v.Input.RevokedIssuers}
}

func (v bundleVector) state() format.State {
	if v.Input.State == nil {
		return format.State{}
	}
	saved := savedState{Memory: v.Input.State.memory, Revocations: v.Input.State.Revocations}
	return saved.formatState()
}

func (v bundleVector) verify(now int64) (*verified, error) {
	return verifyDocument(v.Input.Bundle, v.settings(), v.Input.Instance, verifyInput{
		state: v.state(), now: now, installed: v.Input.Installed, fromFile: v.Input.FromFile,
	})
}

func TestTheVerifierCodesMapToTheSameSDKCodesAsTypeScript(t *testing.T) {
	var codes exportedCodes
	readJSON(t, filepath.Join("testdata", "codes.json"), &codes)
	got := map[string]string{}
	for code, sdk := range verifierToSDK {
		got[string(code)] = string(sdk)
	}
	for reason, sdk := range expiredToSDK {
		got[string(reason)] = string(sdk)
	}
	if !maps.Equal(got, codes.VerifierToSDK) {
		t.Fatalf("verifierToSDK = %v, want %v", got, codes.VerifierToSDK)
	}
}

func TestEveryLicenseVectorThroughTheSDK(t *testing.T) {
	vectors := licenseVectors(t)
	if len(vectors) < 100 && !devRootHonored {
		t.Fatalf("only %d license vectors", len(vectors))
	}
	var codes exportedCodes
	readJSON(t, filepath.Join("testdata", "codes.json"), &codes)
	for _, vector := range vectors {
		t.Run(vector.ID, func(t *testing.T) {
			expected := vector.Expected
			if vector.Input.Instance == "" {
				if expected.Result != "error" {
					t.Fatalf("a vector without instance must be an error")
				}
				return
			}
			document, err := vector.verify(vector.Input.Now)
			if expected.Result == "error" {
				var failure *Error
				if !errors.As(err, &failure) {
					t.Fatalf("got %v, want %s", err, expected.Code)
				}
				wantCause := expected.Cause
				if wantCause == "" && codes.VerifierToSDK[expected.Code] == string(CodeInvalidDocument) {
					wantCause = expected.Code
				}
				if string(failure.Code) != codes.VerifierToSDK[expected.Code] || failure.Cause != wantCause {
					t.Fatalf("got %s (%s), want %s (%s)", failure.Code, failure.Cause, codes.VerifierToSDK[expected.Code], wantCause)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			state, reason := stateAt(&document.accepted, vector.Input.Now)
			wantReason := ErrorCode(codes.VerifierToSDK[expected.Reason])
			features := slices.Sorted(slices.Values(document.features))
			wantFeatures := slices.Sorted(slices.Values(append([]string{}, expected.Features...)))
			if string(state) != expected.Result || reason != wantReason || !slices.Equal(features, wantFeatures) || !maps.Equal(document.limits, expected.Limits) && len(document.limits)+len(expected.Limits) > 0 {
				t.Fatalf("got %s %s %v %v, want %+v", state, reason, features, document.limits, expected)
			}
		})
	}
}

func TestTheLiveStateMatchesTheVerifierAtEveryBoundary(t *testing.T) {
	for _, vector := range licenseVectors(t) {
		if vector.Expected.Result == "error" || vector.Input.Instance == "" {
			continue
		}
		t.Run(vector.ID, func(t *testing.T) {
			document, err := vector.verify(vector.Input.Now)
			if err != nil {
				t.Fatal(err)
			}
			clockMark := max(document.memory.MaxIat, document.memory.MaxSeenNow, document.claims.Iat)
			issuerGraceUntil := document.issuer.Exp + document.issuer.Grace
			boundaries := []int64{document.claims.Exp, document.graceUntil, issuerGraceUntil, clockMark - 86400 - clockToleranceSeconds}
			times := []int64{vector.Input.Now}
			for _, boundary := range boundaries {
				for _, now := range []int64{boundary - 1, boundary, boundary + 1} {
					if now >= 0 {
						times = append(times, now)
					}
				}
			}
			for _, now := range times {
				truth, err := format.VerifyBundle(vector.Input.Bundle, format.BundleOptions{
					Product: vector.Input.Product, Roots: vector.Input.Roots, DevRoot: vector.Input.DevRoot, Instance: vector.Input.Instance,
					RevokedIssuers: vector.Input.RevokedIssuers, State: document.state, Now: now, Installed: true,
				})
				if err != nil {
					t.Fatalf("now %d: %v", now, err)
				}
				wantReason := ErrorCode("")
				if truth.Status == format.StatusExpired {
					wantReason = expiredToSDK[truth.Reason]
				}
				if state, reason := stateAt(&document.accepted, now); string(state) != string(truth.Status) || reason != wantReason {
					t.Fatalf("now %d: got %s %s, want %s %s", now, state, reason, truth.Status, wantReason)
				}
			}
		})
	}
}
