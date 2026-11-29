package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"marquekey.com/go/format"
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

func vectorKey(t *testing.T, vector relayVector) *format.SeedKey {
	t.Helper()
	key, err := format.ParseSeed(vector.Seed)
	if err != nil {
		t.Fatalf("seed: %v", err)
	}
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

func trailerOf(t *testing.T, text string) exportTrailer {
	t.Helper()
	var trailer exportTrailer
	if err := json.Unmarshal([]byte(text), &trailer); err != nil {
		t.Fatal(err)
	}
	return trailer
}

func withoutSignature(t *testing.T, text string) exportTrailer {
	t.Helper()
	trailer := trailerOf(t, text)
	trailer.Signature = ""
	return trailer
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
		writtenLines, writtenTrailer := splitExport(string(data))
		lines, trailer := splitExport(entry.File)
		if writtenLines != lines || withoutSignature(t, writtenTrailer) != withoutSignature(t, trailer) {
			t.Fatalf("%s: the relay writes\n%s\nthe contract says\n%s", entry.Name, data, entry.File)
		}
		written := trailerOf(t, writtenTrailer)
		if err := format.Verify(vector.PublicKey, format.DomainRelayBatch, exportCanon(written, []byte(writtenLines)), written.Signature); err != nil {
			t.Fatalf("%s: the signature the relay writes does not verify: %v", entry.Name, err)
		}
		if trailerOf(t, trailer).Signature != entry.Signature {
			t.Fatalf("%s: the trailer of the file does not carry the signature of the entry", entry.Name)
		}
		if err := format.Verify(vector.PublicKey, format.DomainRelayBatch, []byte(entry.Canon), entry.Signature); err != nil {
			t.Fatalf("%s: the signature of the contract does not verify: %v", entry.Name, err)
		}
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
	public := vectorKey(t, vector).PublicKey()
	for _, entry := range vector.Invalid {
		lines, text := splitExport(entry.File)
		trailer := trailerOf(t, text)
		if format.Verify(public, format.DomainRelayBatch, exportCanon(trailer, []byte(lines)), trailer.Signature) == nil {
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
