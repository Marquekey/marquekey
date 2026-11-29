package main

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

var relayVectorPath = filepath.Join("..", "..", "packages", "contracts", "src", "instance", "relay.vector.json")

type relayVectorExport struct {
	Name         string   `json:"name"`
	Relay        string   `json:"relay"`
	ExportedAt   string   `json:"exportedAt"`
	LastImportAt string   `json:"lastImportAt"`
	Requests     []string `json:"requests"`
	Lines        string   `json:"lines"`
	LinesSha256  string   `json:"linesSha256"`
	Canon        string   `json:"canon"`
	Signature    string   `json:"signature"`
	File         string   `json:"file"`
}

type relayVector struct {
	Seed         string              `json:"seed"`
	PublicKey    string              `json:"publicKey"`
	CanonPrefix  string              `json:"canonPrefix"`
	TrailerStart string              `json:"trailerStart"`
	Exports      []relayVectorExport `json:"exports"`
	Invalid      []struct {
		Name string `json:"name"`
		File string `json:"file"`
	} `json:"invalid"`
	Result struct {
		File  string           `json:"file"`
		Lines []map[string]any `json:"lines"`
	} `json:"result"`
}

func readRelayVector(t *testing.T) relayVector {
	t.Helper()
	data, err := os.ReadFile(relayVectorPath)
	if err != nil {
		t.Fatal(err)
	}
	var vector relayVector
	if err := json.Unmarshal(data, &vector); err != nil {
		t.Fatal(err)
	}
	return vector
}

func vectorKey(t *testing.T, vector relayVector) ed25519.PrivateKey {
	t.Helper()
	seed, err := base64.RawURLEncoding.DecodeString(vector.Seed)
	if err != nil || len(seed) != ed25519.SeedSize {
		t.Fatalf("seed: %v", err)
	}
	key := ed25519.NewKeyFromSeed(seed)
	if publicKeyOf(key) != vector.PublicKey {
		t.Fatal("the seed of the vector does not give its public key")
	}
	return key
}

func splitExport(file string) (string, string) {
	end := strings.TrimRight(file, "\n")
	start := strings.LastIndex(end, "\n") + 1
	return file[:start], end[start:]
}

func TestTheRelayWritesTheSharedVectorOfTheExport(t *testing.T) {
	vector := readRelayVector(t)
	if exportCanonPrefix != vector.CanonPrefix {
		t.Fatalf("canon prefix %q, the contract says %q", exportCanonPrefix, vector.CanonPrefix)
	}
	key := vectorKey(t, vector)
	for _, entry := range vector.Exports {
		at, err := time.Parse(time.RFC3339, entry.ExportedAt)
		if err != nil {
			t.Fatal(err)
		}
		r := &relay{config: config{RelayID: entry.Relay}, key: key}
		requests := []*pendingRequest{}
		for _, token := range entry.Requests {
			requests = append(requests, &pendingRequest{Token: token})
		}
		data, err := r.signedExport(requests, entry.LastImportAt, at)
		if err != nil {
			t.Fatal(err)
		}
		if string(data) != entry.File {
			t.Fatalf("%s: the relay writes\n%s\nthe contract says\n%s", entry.Name, data, entry.File)
		}
		lines, trailer := splitExport(entry.File)
		if lines != entry.Lines || !strings.HasPrefix(trailer, vector.TrailerStart) {
			t.Fatalf("%s: lines or trailer start differ", entry.Name)
		}
		sum := sha256.Sum256([]byte(lines))
		if hex.EncodeToString(sum[:]) != entry.LinesSha256 {
			t.Fatalf("%s: sha256 of the lines differs", entry.Name)
		}
		canon := exportCanon(exportTrailer{Relay: entry.Relay, ExportedAt: entry.ExportedAt, LastImportAt: entry.LastImportAt}, []byte(lines))
		if string(canon) != entry.Canon {
			t.Fatalf("%s: canon %q, the contract says %q", entry.Name, canon, entry.Canon)
		}
	}
}

func TestTheSignatureOfTheSharedVectorFailsWhenTheFileChanges(t *testing.T) {
	vector := readRelayVector(t)
	public := vectorKey(t, vector).Public().(ed25519.PublicKey)
	for _, entry := range vector.Invalid {
		lines, text := splitExport(entry.File)
		var trailer exportTrailer
		if err := json.Unmarshal([]byte(text), &trailer); err != nil {
			t.Fatal(err)
		}
		signature, err := base64.RawURLEncoding.DecodeString(trailer.Signature)
		if err != nil {
			t.Fatal(err)
		}
		if ed25519.Verify(public, exportCanon(trailer, []byte(lines)), signature) {
			t.Fatalf("%s: the signature verifies", entry.Name)
		}
	}
}

func TestTheRelayReadsTheSharedVectorOfTheAnswer(t *testing.T) {
	vector := readRelayVector(t)
	lines, err := readResultLines(strings.NewReader(vector.Result.File))
	if err != nil {
		t.Fatal(err)
	}
	expected := []resultLine{}
	for _, fields := range vector.Result.Lines {
		line := resultLine{}
		line.RequestHash, _ = fields["requestHash"].(string)
		line.OK, _ = fields["ok"].(bool)
		line.Bundle, _ = fields["bundle"].(string)
		line.ActivationID, _ = fields["activationId"].(string)
		line.Code, _ = fields["code"].(string)
		expected = append(expected, line)
	}
	if !reflect.DeepEqual(lines, expected) {
		t.Fatalf("read %+v, the contract says %+v", lines, expected)
	}
}
