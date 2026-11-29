package marquekey

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"path/filepath"
	"reflect"
	"slices"
	"testing"
	"time"

	"marquekey.com/go/format"
)

var brandVectorsDir = filepath.Join("..", "format", "vectors", "brand")

type brandVector struct {
	ID    string `json:"id"`
	Input struct {
		Bundle         string                             `json:"bundle"`
		Product        string                             `json:"product"`
		Roots          []string                           `json:"roots"`
		Now            int64                              `json:"now"`
		RevokedIssuers []string                           `json:"revokedIssuers"`
		Revocations    map[string]format.StoredRevocation `json:"revocations"`
		Assets         map[string]string                  `json:"assets"`
	} `json:"input"`
	Expected struct {
		Verifier struct {
			Result   string           `json:"result"`
			Code     string           `json:"code"`
			Reason   string           `json:"reason"`
			Warnings []format.Warning `json:"warnings"`
		} `json:"verifier"`
		SDK struct {
			Result string          `json:"result"`
			Code   string          `json:"code"`
			Cause  string          `json:"cause"`
			Sub    string          `json:"sub"`
			Ver    int64           `json:"ver"`
			Brand  json.RawMessage `json:"brand"`
			Assets int             `json:"assets"`
		} `json:"sdk"`
	} `json:"expected"`
}

func brandVectors(t *testing.T) []brandVector {
	t.Helper()
	var index struct {
		Vectors []struct {
			File string `json:"file"`
		} `json:"vectors"`
	}
	readJSON(t, filepath.Join(brandVectorsDir, "index.json"), &index)
	if len(index.Vectors) < 30 {
		t.Fatalf("only %d brand vectors", len(index.Vectors))
	}
	vectors := make([]brandVector, 0, len(index.Vectors))
	for _, entry := range index.Vectors {
		var vector brandVector
		readJSON(t, filepath.Join(brandVectorsDir, entry.File), &vector)
		vectors = append(vectors, vector)
	}
	return vectors
}

func assetsOf(t *testing.T, vector brandVector) map[string][]byte {
	t.Helper()
	assets := make(map[string][]byte, len(vector.Input.Assets))
	for path, text := range vector.Input.Assets {
		bytes, err := base64.RawURLEncoding.DecodeString(text)
		if err != nil {
			t.Fatal(err)
		}
		assets[path] = bytes
	}
	return assets
}

func storageOf(t *testing.T, product string, revocations map[string]format.StoredRevocation) Storage {
	t.Helper()
	identity, err := newIdentity()
	if err != nil {
		t.Fatal(err)
	}
	state := &savedState{
		V:           stateVersion,
		Product:     product,
		Identity:    identity,
		Memory:      memory{MaxIatBySub: map[string]int64{}},
		Revocations: revocations,
	}
	data, err := encodeState(state)
	if err != nil {
		t.Fatal(err)
	}
	storage := MemoryStorage()
	if err := storage.Write(context.Background(), &Stored{Version: 1, Data: data}); err != nil {
		t.Fatal(err)
	}
	return storage
}

func brandConfig(t *testing.T, vector brandVector) Config {
	t.Helper()
	return Config{
		Product:        vector.Input.Product,
		PublicKeys:     vector.Input.Roots,
		RevokedIssuers: vector.Input.RevokedIssuers,
		Clock:          func() time.Time { return time.Unix(vector.Input.Now, 0) },
		Storage:        storageOf(t, vector.Input.Product, vector.Input.Revocations),
	}
}

func TestBrandVectorsThroughTheVerifier(t *testing.T) {
	for _, vector := range brandVectors(t) {
		t.Run(vector.ID, func(t *testing.T) {
			want := vector.Expected.Verifier
			result, err := format.VerifyBrandBundle(vector.Input.Bundle, format.BundleOptions{
				Product:        vector.Input.Product,
				Roots:          vector.Input.Roots,
				RevokedIssuers: vector.Input.RevokedIssuers,
				Now:            vector.Input.Now,
				State:          format.State{Revocations: vector.Input.Revocations},
			})
			if want.Result == "error" {
				var formatErr *format.Error
				if !errors.As(err, &formatErr) || string(formatErr.Code) != want.Code {
					t.Fatalf("err = %v, want %s", err, want.Code)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if string(result.Status) != want.Result || string(result.Reason) != want.Reason {
				t.Fatalf("got %s %s, want %s %s", result.Status, result.Reason, want.Result, want.Reason)
			}
			if !slices.Equal(result.Warnings, want.Warnings) {
				t.Fatalf("warnings = %v, want %v", result.Warnings, want.Warnings)
			}
		})
	}
}

func jsonValue(t *testing.T, raw []byte) any {
	t.Helper()
	var value any
	if err := json.Unmarshal(raw, &value); err != nil {
		t.Fatal(err)
	}
	return value
}

func TestBrandVectorsThroughTheSDK(t *testing.T) {
	for _, vector := range brandVectors(t) {
		t.Run(vector.ID, func(t *testing.T) {
			want := vector.Expected.SDK
			claims, err := VerifyBrand(context.Background(), brandConfig(t, vector), vector.Input.Bundle, assetsOf(t, vector))
			if want.Result == "error" {
				var sdkErr *Error
				if !errors.As(err, &sdkErr) || string(sdkErr.Code) != want.Code || sdkErr.Cause != want.Cause {
					t.Fatalf("err = %#v, want %s %s", err, want.Code, want.Cause)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if claims.Sub != want.Sub || claims.Ver != want.Ver || len(claims.Assets) != want.Assets {
				t.Fatalf("claims = %+v", claims)
			}
			if !reflect.DeepEqual(jsonValue(t, claims.Brand), jsonValue(t, want.Brand)) {
				t.Fatalf("brand = %s, want %s", claims.Brand, want.Brand)
			}
		})
	}
}

func validBrandVector(t *testing.T) brandVector {
	t.Helper()
	vectors := brandVectors(t)
	index := slices.IndexFunc(vectors, func(vector brandVector) bool { return vector.ID == "valid" })
	if index < 0 {
		t.Fatal("no valid vector")
	}
	return vectors[index]
}

func TestVerifyBrandOnlyReadsTheStorageAndAcceptsAnEmptyOne(t *testing.T) {
	vector := validBrandVector(t)
	cfg := brandConfig(t, vector)
	before, _ := cfg.Storage.Read(context.Background())
	if _, err := VerifyBrand(context.Background(), cfg, vector.Input.Bundle, assetsOf(t, vector)); err != nil {
		t.Fatal(err)
	}
	after, _ := cfg.Storage.Read(context.Background())
	if *before != *after {
		t.Fatal("the storage changed")
	}
	cfg.Storage = MemoryStorage()
	if _, err := VerifyBrand(context.Background(), cfg, vector.Input.Bundle, assetsOf(t, vector)); err != nil {
		t.Fatal(err)
	}
}

func TestVerifyBrandRejectsTheSavedStateOfAnotherProduct(t *testing.T) {
	vector := validBrandVector(t)
	cfg := brandConfig(t, vector)
	cfg.Storage = storageOf(t, "prod_someone_else", nil)
	_, err := VerifyBrand(context.Background(), cfg, vector.Input.Bundle, assetsOf(t, vector))
	var sdkErr *Error
	if !errors.As(err, &sdkErr) || sdkErr.Code != CodeInvalidConfig {
		t.Fatalf("err = %v", err)
	}
}
