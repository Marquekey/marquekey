package conformance

import (
	"os"
	"testing"
)

func TestVectorsCarryTheirIndexCategory(t *testing.T) {
	fromDir := loadTestVectors(t)
	fromFS, err := LoadVectorsFS(os.DirFS(vectorsDir))
	if err != nil || len(fromFS) != len(fromDir) {
		t.Fatalf("fs load: %d vectors, %v", len(fromFS), err)
	}
	for i, vector := range fromFS {
		if vector.Category == "" || vector.ID != fromDir[i].ID || vector.Category != fromDir[i].Category {
			t.Fatalf("vector %d: %q in %q", i, vector.ID, vector.Category)
		}
	}
	report := Run(Options{Vectors: fromFS[:1], Verifier: Command{Path: "/nonexistent/verifier"}})
	if report.Results[0].Category != fromFS[0].Category {
		t.Fatalf("result category %q", report.Results[0].Category)
	}
}
