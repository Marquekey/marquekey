package conformance

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestAdapterAnswersEveryOffSpecProbe(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", "..", "..", "format", "conformance", "fixtures", "adapter-probes.json"))
	if err != nil {
		t.Fatal(err)
	}
	var probes []struct {
		Name  string `json:"name"`
		Line  string `json:"line"`
		Reply any    `json:"reply"`
	}
	if err := json.Unmarshal(data, &probes); err != nil || len(probes) == 0 {
		t.Fatalf("probes: %v", err)
	}
	var input strings.Builder
	for _, probe := range probes {
		input.WriteString(probe.Line + "\n")
	}
	var output bytes.Buffer
	if err := ServeAdapter(strings.NewReader(input.String()), &output); err != nil {
		t.Fatal(err)
	}
	if bytes.ContainsAny(output.Bytes(), "\u2028\u2029") {
		t.Fatal("a reply carries a raw U+2028 or U+2029")
	}
	replies := strings.Split(strings.TrimSuffix(output.String(), "\n"), "\n")
	if len(replies) != len(probes) {
		t.Fatalf("%d replies for %d probes", len(replies), len(probes))
	}
	for i, probe := range probes {
		var got any
		if err := json.Unmarshal([]byte(replies[i]), &got); err != nil || !reflect.DeepEqual(got, probe.Reply) {
			t.Errorf("%s: got %s, want %v", probe.Name, replies[i], probe.Reply)
		}
	}
}
