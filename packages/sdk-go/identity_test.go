package marquekey

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"sync/atomic"
	"testing"

	"marquekey.com/go/format"
)

type countingStorage struct {
	CASStorage
	writes atomic.Int64
}

func (s *countingStorage) Write(ctx context.Context, next *Stored) error {
	s.writes.Add(1)
	return s.CASStorage.Write(ctx, next)
}

func (s *countingStorage) CompareAndSet(ctx context.Context, prev, next *Stored) (bool, error) {
	swapped, err := s.CASStorage.CompareAndSet(ctx, prev, next)
	if swapped {
		s.writes.Add(1)
	}
	return swapped, err
}

func newCountingStorage() *countingStorage {
	return &countingStorage{CASStorage: MemoryStorage().(CASStorage)}
}

func withSavedIdentity(t *testing.T, storage Storage, identity any) {
	t.Helper()
	saved := savedOf(t, storage)
	saved["identity"] = identity
	data, err := json.Marshal(saved)
	if err != nil {
		t.Fatal(err)
	}
	stored, _ := storage.Read(context.Background())
	if err := storage.Write(context.Background(), &Stored{Version: stored.Version + 1, Data: string(data)}); err != nil {
		t.Fatal(err)
	}
}

func seedOf(t *testing.T, storage Storage) string {
	t.Helper()
	identity, _ := savedOf(t, storage)["identity"].(map[string]any)
	seed, _ := identity["seed"].(string)
	return seed
}

func jktOfSeed(t *testing.T, seed string) string {
	t.Helper()
	key, err := format.ParseSeed(seed)
	if err != nil {
		t.Fatal(err)
	}
	jkt, err := format.Thumbprint(key.PublicKeyBytes())
	if err != nil {
		t.Fatal(err)
	}
	return jkt
}

func TestTheStateKeepsOnlyTheSeedAndTheActivationCarriesThePublicKeyDerivedFromIt(t *testing.T) {
	server := newTestServer(t)
	storage := newCountingStorage()
	license := server.activated(t, server.config(storage))
	identity, _ := savedOf(t, storage)["identity"].(map[string]any)
	if keys := slices.Collect(maps.Keys(identity)); !slices.Equal(keys, []string{"seed"}) {
		t.Fatalf("identity keys %v", keys)
	}
	seed := seedOf(t, storage)
	if len(seed) != format.SeedLength {
		t.Fatalf("seed length %d", len(seed))
	}
	public, err := format.PublicKeyOf(seed)
	if err != nil {
		t.Fatal(err)
	}
	jkt := jktOfSeed(t, seed)
	activation, ok := server.activations[jkt]
	if !ok || activation.jwk.Kty != "AKP" || activation.jwk.Alg != "mldsa65-ed25519" || activation.jwk.Pub != public {
		t.Fatalf("activation %v %+v", ok, activation)
	}
	if license.core.identity.jkt != jkt {
		t.Fatalf("instance %s want %s", license.core.identity.jkt, jkt)
	}
}

func TestAPublicKeyStoredNextToTheSeedIsIgnoredAndRecomputedThroughCompareAndSet(t *testing.T) {
	server := newTestServer(t)
	storage := newCountingStorage()
	server.activated(t, server.config(storage)).Close()
	seed := seedOf(t, storage)
	_, other, err := format.GenerateSigningKey()
	if err != nil {
		t.Fatal(err)
	}
	withSavedIdentity(t, storage, map[string]string{"seed": seed, "x": other, "pub": other})
	replica, err := Load(context.Background(), server.config(storage))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(replica.Close)
	if replica.State() != StateValid || replica.core.identity.jkt != jktOfSeed(t, seed) {
		t.Fatalf("replica %s %s", replica.State(), replica.core.identity.jkt)
	}
	if err := replica.SetServer(context.Background(), "https://licenses.acme.test"); err != nil {
		t.Fatal(err)
	}
	identity, _ := savedOf(t, storage)["identity"].(map[string]any)
	if !maps.Equal(identity, map[string]any{"seed": seed}) {
		t.Fatalf("identity after a write %v", identity)
	}
}

func TestAStateWithAnotherIdentityShapeIsInvalidConfigStorageAndIsNotOverwritten(t *testing.T) {
	server := newTestServer(t)
	shapes := []any{
		map[string]string{"x": "a", "d": "b"},
		map[string]string{"seed": "c"},
		map[string]string{"seed": "!" + string(make([]byte, format.SeedLength-1))},
		map[string]string{},
		"seed",
	}
	for _, shape := range shapes {
		storage := newCountingStorage()
		server.activated(t, server.config(storage)).Close()
		withSavedIdentity(t, storage, shape)
		before, _ := storage.Read(context.Background())
		writes := storage.writes.Load()
		_, err := Load(context.Background(), server.config(storage))
		var failure *Error
		if codeOf(err) != CodeInvalidConfig || !errors.As(err, &failure) || failure.Cause != "Storage" {
			t.Fatalf("identity %v: %v", shape, err)
		}
		after, _ := storage.Read(context.Background())
		if *after != *before || storage.writes.Load() != writes {
			t.Fatalf("identity %v: the state was overwritten", shape)
		}
	}
}
