package server

import (
	"crypto/rand"
	"errors"
	"io/fs"
	"os"

	"github.com/marquekey/marquekey/apps/cli/internal/output"
	"github.com/marquekey/marquekey/apps/cli/internal/profiles"

	"marquekey.com/go/format"
)

const (
	FileName     = "dev-activations.json"
	ulidAlphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
)

type activation struct {
	ID            string     `json:"id"`
	Product       string     `json:"product"`
	License       string     `json:"license"`
	JKT           string     `json:"jkt"`
	JWK           format.JWK `json:"jwk"`
	Epoch         int64      `json:"epoch"`
	LastIat       int64      `json:"lastIat"`
	Bundle        string     `json:"bundle"`
	Settings      string     `json:"settings"`
	RenewAt       int64      `json:"renewAt"`
	DeactivatedAt int64      `json:"deactivatedAt,omitempty"`
}

type saved struct {
	Version     int           `json:"version"`
	Activations []*activation `json:"activations"`
}

func RandomID(prefix string) string {
	random := make([]byte, 25)
	_, _ = rand.Read(random)
	id := []byte(prefix + "_0")
	for _, b := range random {
		id = append(id, ulidAlphabet[b%32])
	}
	return string(id)
}

func load(store profiles.Store, path string) (saved, error) {
	state := saved{Version: 1}
	found, err := store.ReadJSON(path, &state, &state.Version)
	if err != nil {
		return saved{}, err
	}
	if !found {
		return saved{Version: 1}, nil
	}
	return state, nil
}

func Reset(path string) (bool, error) {
	err := os.Remove(path)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, output.Internal(err)
	}
	return true, nil
}

func (s saved) find(product, license, jkt string) *activation {
	for _, entry := range s.Activations {
		if entry.Product == product && entry.License == license && entry.JKT == jkt {
			return entry
		}
	}
	return nil
}

func (s *saved) put(entry *activation) {
	for index, existing := range s.Activations {
		if existing.Product == entry.Product && existing.License == entry.License && existing.JKT == entry.JKT {
			s.Activations[index] = entry
			return
		}
	}
	s.Activations = append(s.Activations, entry)
}
