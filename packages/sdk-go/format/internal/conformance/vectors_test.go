package conformance

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

var vectorsDir = filepath.Join("..", "..", "..", "..", "format", "vectors", "v1")

func loadTestVectors(t *testing.T) []Vector {
	t.Helper()
	vectors, err := LoadVectors(vectorsDir)
	if err != nil {
		t.Fatalf("load vectors: %v", err)
	}
	data, err := os.ReadFile(filepath.Join(vectorsDir, "index.json"))
	if err != nil {
		t.Fatal(err)
	}
	var index struct {
		Vectors []json.RawMessage `json:"vectors"`
	}
	if err := json.Unmarshal(data, &index); err != nil || len(index.Vectors) == 0 || len(vectors) != len(index.Vectors) {
		t.Fatalf("index.json lists %d vectors, loaded %d (%v)", len(index.Vectors), len(vectors), err)
	}
	return vectors
}

func TestEveryVectorInProcess(t *testing.T) {
	for _, vector := range loadTestVectors(t) {
		if (vector.Build == "dev-root") != devBuild {
			continue
		}
		t.Run(vector.ID, func(t *testing.T) {
			line := answer([]byte(vector.requestLine()))
			if result := judge(vector, reply{line: line}); result.Status != StatusPassed {
				t.Fatalf("%s: %+v (reply %s)", result.Status, result.Diffs, line)
			}
		})
	}
}

func TestDevRootVectorsNeedTheTaggedBuild(t *testing.T) {
	var input map[string]json.RawMessage
	for _, vector := range loadTestVectors(t) {
		if vector.ID != "valid/dev-root" {
			continue
		}
		if err := json.Unmarshal([]byte(stringify(fieldOf(vector.value, "input"))), &input); err != nil {
			t.Fatal(err)
		}
		result := outcomeOf("bundle", input)
		if devBuild && result["result"] != "valid" {
			t.Fatalf("tagged build rejected the dev root: %v", result)
		}
		if !devBuild && (result["result"] != "error" || result["code"] != "unknown_root") {
			t.Fatalf("default build must answer unknown_root, got %v", result)
		}
		return
	}
	t.Fatal("valid/dev-root not found")
}
